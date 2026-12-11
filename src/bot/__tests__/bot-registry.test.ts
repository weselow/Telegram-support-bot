import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { inspect } from 'node:util';
import { Api, Bot, GrammyError, HttpError, type BotError, type Context } from 'grammy';
import type { Update, UserFromGetMe } from 'grammy/types';
import { recordTelegramFailure } from '../../services/project-event.service.js';

vi.mock('../../services/project-event.service.js', () => ({ recordTelegramFailure: vi.fn() }));

const { env } = vi.hoisted(() => ({
  env: {
    BOT_UPDATES_MODE: 'webhook' as 'webhook' | 'polling',
    SUPPORT_DOMAIN: 'support.example.com' as string | undefined,
  },
}));

vi.mock('../../config/env.js', () => ({ env }));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: {
    findStartable: vi.fn(),
    findByProjectId: vi.fn(),
    getBotToken: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../bot.js', () => ({
  registerHandlers: vi.fn(),
}));

import {
  connectProjectBot,
  enqueueUpdate,
  ensureWebhook,
  findWebhookTarget,
  getProjectBot,
  getSupportDesk,
  setProjectGroup,
  setWebhooks,
  startBots,
  stopBots,
  stopProjectBot,
} from '../bot-registry.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { registerHandlers } from '../bot.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

const FIRST_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
/** Токен настоящего вида — его ловит и вычистка журнала */
const REAL_TOKEN = '111111111:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const DEFAULT_UPDATES = [
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'business_connection',
  'business_message',
  'edited_business_message',
  'deleted_business_messages',
  'inline_query',
  'chosen_inline_result',
  'callback_query',
  'shipping_query',
  'pre_checkout_query',
  'purchased_paid_media',
  'poll',
  'poll_answer',
  'my_chat_member',
  'chat_join_request',
  'chat_boost',
  'removed_chat_boost',
];

function connection(projectId: number, id: string) {
  return {
    id,
    projectId,
    botId: BigInt(projectId),
    botUsername: `bot_${String(projectId)}`,
    botName: null,
    botTokenEncrypted: 'v1:cipher',
    webhookSecret: `secret-${String(projectId)}`,
    groupId: null,
    groupTitle: null,
    groupLinkedAt: null,
    groupLinkedByTgUserId: null,
    status: 'ACTIVE' as const,
    statusChangedAt: null,
    linkCode: null,
    linkCodeExpiresAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };
}

function botInfo(id: number): UserFromGetMe {
  return {
    id,
    is_bot: true,
    first_name: `Bot ${String(id)}`,
    username: `bot_${String(id)}`,
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  };
}

function apiError(code: number, description: string): GrammyError {
  return new GrammyError(
    `Call to 'getMe' failed! (${String(code)}: ${description})`,
    { ok: false, error_code: code, description },
    'getMe',
    {}
  );
}

/** getMe отвечает по токену: «<номер бота>:...» — бот с этим номером, иначе — заданная ошибка */
function answerGetMe(failures: Record<string, Error> = {}): void {
  vi.spyOn(Api.prototype, 'getMe').mockImplementation(function (this: Api) {
    const failure = failures[this.token];
    if (failure) {
      return Promise.reject(failure);
    }
    return Promise.resolve(botInfo(Number(this.token.split(':')[0])));
  });
}

/** Ошибка сети grammy: внутри — ошибка fetch с адресом запроса, в адресе токен */
function networkFailure(method: string): HttpError {
  const fetchFailure = Object.assign(new Error('placeholder'), {
    message: `request to https://api.telegram.org/bot${REAL_TOKEN}/${method} failed, reason: connect ECONNREFUSED`,
    type: 'system',
    code: 'ECONNREFUSED',
  });
  return new HttpError(`Network request for '${method}' failed!`, fetchFailure);
}

/** Всё, что ушло в журнал, — со скрытыми полями ошибок, как их увидел бы человек */
function loggedText(): string {
  const { info, warn, error } = vi.mocked(logger);
  return inspect([info.mock.calls, warn.mock.calls, error.mock.calls], { depth: 20 });
}

/** Бот проекта 1 — с токеном настоящего вида */
function giveFirstBotRealToken(): void {
  vi.mocked(telegramConnectionRepository.getBotToken).mockImplementation((projectId) =>
    Promise.resolve(projectId === 1 ? REAL_TOKEN : `${String(projectId)}:token`)
  );
}

/** getMe, который не отвечает, пока его не отменят по сроку */
function hangUntilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(new HttpError('Network request failed!', signal.reason));
    });
  });
}

function privateMessage(updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1765350000,
      chat: { id: 555, type: 'private', first_name: 'Посетитель' },
      from: { id: 555, is_bot: false, first_name: 'Посетитель' },
      text: `сообщение ${String(updateId)}`,
    },
  };
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Ждёт, пока отработают обещания и проснутся события процесса (unhandledRejection) */
function settle(): Promise<void> {
  return new Promise((done) => setImmediate(done));
}

describe('bot-registry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    env.BOT_UPDATES_MODE = 'webhook';
    env.SUPPORT_DOMAIN = 'support.example.com';
    vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
      connection(1, FIRST_ID),
      connection(2, SECOND_ID),
    ]);
    vi.mocked(telegramConnectionRepository.getBotToken).mockImplementation((projectId) =>
      Promise.resolve(`${String(projectId)}:token`)
    );
    answerGetMe();
    vi.spyOn(Api.prototype, 'getWebhookInfo').mockResolvedValue({
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
    });
    vi.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
    vi.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await stopBots();
    vi.restoreAllMocks();
  });

  describe('startBots', () => {
    it('should start a separate bot with handlers for every startable connection', async () => {
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        { ...connection(1, FIRST_ID), groupId: -1001000000001n },
        connection(2, SECOND_ID),
      ]);

      await startBots();

      const first = getProjectBot(1);
      const second = getProjectBot(2);
      expect(first?.botInfo.id).toBe(1);
      expect(second?.botInfo.id).toBe(2);
      expect(first).not.toBe(second);
      expect(registerHandlers).toHaveBeenCalledWith(first, {
        projectId: 1,
        connectionId: FIRST_ID,
        groupId: -1001000000001,
      });
      expect(registerHandlers).toHaveBeenCalledWith(second, {
        projectId: 2,
        connectionId: SECOND_ID,
        groupId: null,
      });
      const target = findWebhookTarget(SECOND_ID);
      expect(target?.bot).toBe(second);
      expect(target?.projectId).toBe(2);
      expect(target?.webhookSecret).toBe('secret-2');
    });

    it.each([
      [401, 'Unauthorized'],
      [404, 'Not Found'],
    ])(
      'should mark the connection revoked on getMe %i and keep the other bot running',
      async (code, description) => {
        answerGetMe({ '1:token': apiError(code, description) });

        await expect(startBots()).resolves.toBeUndefined();

        expect(telegramConnectionRepository.update).toHaveBeenCalledWith(1, {
          status: 'TOKEN_REVOKED',
        });
        expect(recordTelegramFailure).toHaveBeenCalledWith(1, expect.objectContaining({ error_code: code }), 'group');
        expect(getProjectBot(1)).toBeNull();
        expect(findWebhookTarget(FIRST_ID)).toBeNull();
        expect(getProjectBot(2)?.botInfo.id).toBe(2);
        expect(logger.warn).toHaveBeenCalledWith(
          { projectId: 1, connectionId: FIRST_ID, code },
          'Bot token revoked, bot not started'
        );
        expect(captureError).not.toHaveBeenCalled();
      }
    );

    it.each([
      [
        'a network failure',
        new HttpError('Network request for getMe failed!', new Error('ETIMEDOUT')),
      ],
      ['a Telegram server error', apiError(502, 'Bad Gateway')],
    ])('should skip the bot without marking it revoked on %s', async (_name, failure) => {
      answerGetMe({ '1:token': failure });

      await expect(startBots()).resolves.toBeUndefined();

      expect(telegramConnectionRepository.update).not.toHaveBeenCalled();
      expect(getProjectBot(1)).toBeNull();
      expect(getProjectBot(2)).not.toBeNull();
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'startProjectBot',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });

    it('should log a network failure of getMe without the bot token', async () => {
      giveFirstBotRealToken();
      answerGetMe({ [REAL_TOKEN]: networkFailure('getMe') });

      await startBots();

      expect(logger.error).toHaveBeenCalledWith(
        {
          projectId: 1,
          connectionId: FIRST_ID,
          error: "Network request for 'getMe' failed!",
          code: 'ECONNREFUSED',
        },
        'Could not reach Telegram, bot not started'
      );
      expect(loggedText()).not.toContain(REAL_TOKEN);
    });

    it('should log a Telegram server error with its code', async () => {
      answerGetMe({ '1:token': apiError(502, 'Bad Gateway') });

      await startBots();

      expect(logger.error).toHaveBeenCalledWith(
        {
          projectId: 1,
          connectionId: FIRST_ID,
          error: expect.stringContaining('502: Bad Gateway') as unknown,
          code: 502,
        },
        'Could not reach Telegram, bot not started'
      );
    });

    it('should skip the bot whose token does not decrypt', async () => {
      const failure = new Error('Cannot decrypt token: wrong key or damaged value');
      vi.mocked(telegramConnectionRepository.getBotToken).mockImplementation((projectId) =>
        projectId === 1 ? Promise.reject(failure) : Promise.resolve('2:token')
      );

      await expect(startBots()).resolves.toBeUndefined();

      expect(getProjectBot(1)).toBeNull();
      expect(getProjectBot(2)).not.toBeNull();
      expect(Api.prototype.getMe).toHaveBeenCalledTimes(1);
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'readBotToken',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });

    it('should keep the process alive when the revoked mark cannot be written', async () => {
      answerGetMe({ '1:token': apiError(401, 'Unauthorized') });
      const failure = new Error('database is down');
      vi.mocked(telegramConnectionRepository.update).mockRejectedValue(failure);

      await expect(startBots()).resolves.toBeUndefined();

      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'markTokenRevoked',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });

    it('should not touch webhooks before HTTP is up', async () => {
      await startBots();

      expect(Api.prototype.getWebhookInfo).not.toHaveBeenCalled();
      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
    });

    it('should skip a bot whose getMe hangs, after the deadline and without marking it', async () => {
      vi.useFakeTimers();
      vi.spyOn(Api.prototype, 'getMe').mockImplementation(function (
        this: Api,
        signal?: Parameters<Api['getMe']>[0]
      ) {
        if (this.token === '1:token') {
          return hangUntilAborted(signal as AbortSignal | undefined);
        }
        return Promise.resolve(botInfo(2));
      });

      const started = startBots();
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(started).resolves.toBeUndefined();

      expect(getProjectBot(1)).toBeNull();
      expect(getProjectBot(2)).not.toBeNull();
      expect(telegramConnectionRepository.update).not.toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(expect.any(HttpError), {
        action: 'startProjectBot',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });
  });

  describe('setWebhooks', () => {
    it('should set the webhook of every started bot in webhook mode', async () => {
      await startBots();
      await setWebhooks();

      expect(Api.prototype.setWebhook).toHaveBeenCalledTimes(2);
      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        { secret_token: 'secret-1', allowed_updates: DEFAULT_UPDATES, max_connections: 1 },
        expect.any(AbortSignal)
      );
    });

    it('should log a network failure of the webhook call without the bot token', async () => {
      giveFirstBotRealToken();
      vi.mocked(Api.prototype.getWebhookInfo).mockRejectedValue(networkFailure('getWebhookInfo'));
      await startBots();

      await setWebhooks();

      expect(logger.error).toHaveBeenCalledWith(
        {
          projectId: 1,
          connectionId: FIRST_ID,
          error: "Network request for 'getWebhookInfo' failed!",
          code: 'ECONNREFUSED',
        },
        'Could not set webhook'
      );
      expect(loggedText()).not.toContain(REAL_TOKEN);
    });

    it('should keep running when the webhook cannot be set', async () => {
      const failure = apiError(400, 'Bad Request: bad webhook');
      vi.mocked(Api.prototype.setWebhook).mockRejectedValue(failure);
      await startBots();

      await expect(setWebhooks()).resolves.toBeUndefined();

      expect(getProjectBot(1)).not.toBeNull();
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'ensureWebhook',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });

    it.each(['getWebhookInfo', 'setWebhook'] as const)(
      'should give up on a hanging %s after the deadline',
      async (method) => {
        await startBots();
        vi.useFakeTimers();
        vi.spyOn(Api.prototype, method).mockImplementation((...args: unknown[]) =>
          hangUntilAborted(args.at(-1) as AbortSignal | undefined)
        );

        const setting = setWebhooks();
        await vi.advanceTimersByTimeAsync(15_000);
        await expect(setting).resolves.toBeUndefined();

        expect(captureError).toHaveBeenCalledWith(expect.any(HttpError), {
          action: 'ensureWebhook',
          projectId: 1,
          connectionId: FIRST_ID,
        });
      }
    );

    it('should leave webhooks alone in polling mode', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);
      await startBots();

      await setWebhooks();

      expect(Api.prototype.getWebhookInfo).not.toHaveBeenCalled();
    });
  });

  describe('startBots in polling mode', () => {
    it('should refuse polling with more than one connection', async () => {
      env.BOT_UPDATES_MODE = 'polling';

      await expect(startBots()).rejects.toThrow('BOT_UPDATES_MODE=polling serves a single bot');
      expect(Api.prototype.getMe).not.toHaveBeenCalled();
    });

    it('should poll the single bot and not touch its webhook in polling mode', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      const start = vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);

      await startBots();

      expect(start).toHaveBeenCalledTimes(1);
      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
      expect(findWebhookTarget(FIRST_ID)).toBeNull();
    });

    it('should log a network failure of polling without the bot token', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      giveFirstBotRealToken();
      vi.spyOn(Bot.prototype, 'start').mockRejectedValue(networkFailure('getUpdates'));

      await startBots();
      await vi.waitFor(() => {
        expect(logger.error).toHaveBeenCalledWith(
          {
            projectId: 1,
            connectionId: FIRST_ID,
            error: "Network request for 'getUpdates' failed!",
            code: 'ECONNREFUSED',
          },
          'Polling stopped with an error'
        );
      });
      expect(loggedText()).not.toContain(REAL_TOKEN);
    });

    it('should report a polling failure without crashing', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      const failure = apiError(409, 'Conflict: terminated by other getUpdates request');
      vi.spyOn(Bot.prototype, 'start').mockRejectedValue(failure);

      await startBots();
      await vi.waitFor(() => {
        expect(captureError).toHaveBeenCalledWith(failure, {
          action: 'botPolling',
          projectId: 1,
          connectionId: FIRST_ID,
        });
      });
    });
  });

  describe('ensureWebhook', () => {
    beforeEach(async () => {
      await startBots();
      vi.mocked(Api.prototype.setWebhook).mockClear();
    });

    it('should leave a webhook that already points to the connection alone', async () => {
      vi.mocked(Api.prototype.getWebhookInfo).mockResolvedValue({
        url: `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        has_custom_certificate: false,
        pending_update_count: 0,
        max_connections: 1,
      });

      await ensureWebhook(1);

      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
    });

    it.each([
      ['another address', 'https://old.example.com/telegram/webhook/x', undefined, 1],
      ['another subscription', undefined, ['message'], 1],
      ['parallel delivery', undefined, undefined, 40],
      ['no connection limit reported', undefined, undefined, undefined],
    ])('should set the webhook that has %s', async (_name, url, allowedUpdates, maxConnections) => {
      vi.mocked(Api.prototype.getWebhookInfo).mockResolvedValue({
        url: url ?? `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        has_custom_certificate: false,
        pending_update_count: 0,
        ...(allowedUpdates ? { allowed_updates: allowedUpdates } : {}),
        ...(maxConnections === undefined ? {} : { max_connections: maxConnections }),
      });

      await ensureWebhook(1);

      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        { secret_token: 'secret-1', allowed_updates: DEFAULT_UPDATES, max_connections: 1 },
        expect.any(AbortSignal)
      );
    });

    it('should refuse a project whose bot is not running', async () => {
      await expect(ensureWebhook(99)).rejects.toThrow('Bot of project 99 is not running');
    });
  });

  describe('connectProjectBot', () => {
    beforeEach(() => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(
        connection(1, FIRST_ID)
      );
    });

    it('should start the bot of a new connection and set its webhook', async () => {
      await connectProjectBot(1);

      expect(getProjectBot(1)?.botInfo.id).toBe(1);
      expect(findWebhookTarget(FIRST_ID)?.webhookSecret).toBe('secret-1');
      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        expect.objectContaining({ secret_token: 'secret-1' }),
        expect.anything()
      );
    });

    it('should replace the running bot of the project with the saved one', async () => {
      await startBots();
      const before = getProjectBot(1);
      vi.mocked(telegramConnectionRepository.getBotToken).mockResolvedValue('7:token');

      await connectProjectBot(1);

      expect(getProjectBot(1)).not.toBe(before);
      expect(getProjectBot(1)?.botInfo.id).toBe(7);
      expect(Api.prototype.deleteWebhook).toHaveBeenCalledTimes(1);
      expect(getProjectBot(2)?.botInfo.id).toBe(2);
    });

    it('should refuse when the bot does not answer getMe', async () => {
      answerGetMe({ '1:token': apiError(401, 'Unauthorized') });

      await expect(connectProjectBot(1)).rejects.toThrow('did not start');

      expect(getProjectBot(1)).toBeNull();
    });

    it('should refuse when the webhook cannot be set, keeping the bot', async () => {
      vi.mocked(Api.prototype.setWebhook).mockRejectedValue(networkFailure('setWebhook'));

      await expect(connectProjectBot(1)).rejects.toThrow(HttpError);

      expect(getProjectBot(1)?.botInfo.id).toBe(1);
    });

    it('should refuse a project without a connection', async () => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(null);

      await expect(connectProjectBot(1)).rejects.toThrow('has no Telegram connection');
    });

    it('should poll instead of setting a webhook in polling mode', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      const start = vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);

      await connectProjectBot(1);

      expect(start).toHaveBeenCalledTimes(1);
      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
    });
  });

  describe('stopProjectBot', () => {
    it('should forget the project bot, remove its webhook and keep the other bot', async () => {
      await startBots();

      await stopProjectBot(2);

      expect(getProjectBot(2)).toBeNull();
      expect(getSupportDesk(2)).toBeNull();
      expect(findWebhookTarget(SECOND_ID)).toBeNull();
      expect(enqueueUpdate(SECOND_ID, privateMessage(201))).toBe('stopped');
      expect(Api.prototype.deleteWebhook).toHaveBeenCalledTimes(1);
      expect(vi.mocked(Api.prototype.deleteWebhook).mock.contexts[0]).toMatchObject({
        token: '2:token',
      });
      expect(getProjectBot(1)).not.toBeNull();
      expect(findWebhookTarget(FIRST_ID)).not.toBeNull();
      expect(logger.info).toHaveBeenCalledWith(
        { projectId: 2, connectionId: SECOND_ID },
        'Project bot stopped'
      );
    });

    it('should wait for the queued updates of the bot before removing the webhook', async () => {
      const slow = deferred();
      let finished = false;
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use(async () => {
          await slow.promise;
          finished = true;
        });
      });
      await startBots();
      enqueueUpdate(SECOND_ID, privateMessage(201));

      const stopping = stopProjectBot(2);
      await settle();
      expect(finished).toBe(false);
      expect(Api.prototype.deleteWebhook).not.toHaveBeenCalled();
      slow.resolve();
      await stopping;

      expect(finished).toBe(true);
      expect(Api.prototype.deleteWebhook).toHaveBeenCalledTimes(1);
    });

    it('should make a concurrent second stop wait for the same stop', async () => {
      const slow = deferred();
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use(async () => {
          await slow.promise;
        });
      });
      await startBots();
      enqueueUpdate(SECOND_ID, privateMessage(201));

      const first = stopProjectBot(2);
      let secondDone = false;
      const second = stopProjectBot(2).then(() => {
        secondDone = true;
      });
      await settle();
      expect(secondDone).toBe(false);
      slow.resolve();
      await Promise.all([first, second]);

      expect(Api.prototype.deleteWebhook).toHaveBeenCalledTimes(1);
      await stopProjectBot(2);
      expect(logger.info).toHaveBeenCalledWith(
        { projectId: 2 },
        'Project bot is not running, nothing to stop'
      );
    });

    it('should warn and go on when Telegram refuses to remove the webhook', async () => {
      vi.mocked(Api.prototype.deleteWebhook).mockRejectedValue(apiError(401, 'Unauthorized'));
      await startBots();

      await expect(stopProjectBot(2)).resolves.toBeUndefined();

      expect(getProjectBot(2)).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 2, connectionId: SECOND_ID, code: 401 }),
        'Could not remove webhook of the stopped bot'
      );
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should not write the bot token to the log when the network fails', async () => {
      giveFirstBotRealToken();
      vi.mocked(Api.prototype.deleteWebhook).mockRejectedValue(networkFailure('deleteWebhook'));
      await startBots();

      await stopProjectBot(1);

      expect(loggedText()).not.toContain(REAL_TOKEN);
    });

    it('should do nothing for a project whose bot is not running, so a repeat is harmless', async () => {
      await startBots();
      await stopProjectBot(2);
      vi.mocked(Api.prototype.deleteWebhook).mockClear();

      await expect(stopProjectBot(2)).resolves.toBeUndefined();
      await expect(stopProjectBot(99)).resolves.toBeUndefined();

      expect(Api.prototype.deleteWebhook).not.toHaveBeenCalled();
    });

    it('should stop polling of the project bot', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);
      vi.spyOn(Bot.prototype, 'isRunning').mockReturnValue(true);
      const stop = vi.spyOn(Bot.prototype, 'stop').mockResolvedValue(undefined);
      await startBots();

      await stopProjectBot(1);

      expect(stop).toHaveBeenCalledTimes(1);
      expect(getProjectBot(1)).toBeNull();
    });
  });

  describe('enqueueUpdate', () => {
    let handled: number[];
    let handleUpdate: ReturnType<typeof vi.fn<(ctx: Context) => Promise<void>>>;
    let onBotError: ReturnType<typeof vi.fn<(error: BotError) => void>>;

    beforeEach(async () => {
      handled = [];
      handleUpdate = vi.fn((ctx: Context) => {
        handled.push(ctx.update.update_id);
        return Promise.resolve();
      });
      onBotError = vi.fn();
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use((ctx) => handleUpdate(ctx));
        instance.catch(onBotError);
      });
      await startBots();
    });

    it('should hand an update to the bot of its connection', async () => {
      expect(enqueueUpdate(SECOND_ID, privateMessage(201))).toBe('queued');

      await vi.waitFor(() => {
        expect(handled).toEqual([201]);
      });
      expect(vi.mocked(handleUpdate).mock.calls[0]?.[0].me.id).toBe(2);
    });

    it('should refuse an update of a connection that is not running', () => {
      expect(enqueueUpdate('33333333-3333-4333-8333-333333333333', privateMessage(1))).toBe(
        'stopped'
      );
    });

    it('should refuse updates when the app polls', () => {
      env.BOT_UPDATES_MODE = 'polling';

      expect(enqueueUpdate(FIRST_ID, privateMessage(1))).toBe('stopped');
    });

    it('should refuse an update over the queue limit of its bot and warn', async () => {
      const held = deferred();
      handleUpdate.mockImplementation(() => held.promise);

      const outcomes = Array.from({ length: 1000 }, (_item, index) =>
        enqueueUpdate(FIRST_ID, privateMessage(index + 1))
      );
      const overflow = enqueueUpdate(FIRST_ID, privateMessage(5000));

      expect(new Set(outcomes)).toEqual(new Set(['queued']));
      expect(overflow).toBe('full');
      expect(logger.warn).toHaveBeenCalledWith(
        { projectId: 1, connectionId: FIRST_ID, pending: 1000 },
        'Webhook queue is full, update refused'
      );
      expect(enqueueUpdate(SECOND_ID, privateMessage(6000))).toBe('queued');
      held.resolve();
      await vi.waitFor(() => {
        expect(handleUpdate).toHaveBeenCalledTimes(1001);
      });
      expect(enqueueUpdate(FIRST_ID, privateMessage(7000))).toBe('queued');
    });

    it('should handle updates of one bot one at a time, in order of arrival', async () => {
      const first = deferred();
      const order: string[] = [];
      handleUpdate.mockImplementation(async (ctx: Context) => {
        order.push(`start ${String(ctx.update.update_id)}`);
        if (ctx.update.update_id === 101) {
          await first.promise;
        }
        order.push(`end ${String(ctx.update.update_id)}`);
      });

      enqueueUpdate(FIRST_ID, privateMessage(101));
      enqueueUpdate(FIRST_ID, privateMessage(102));
      await settle();
      expect(order).toEqual(['start 101']);

      first.resolve();
      await vi.waitFor(() => {
        expect(order).toEqual(['start 101', 'end 101', 'start 102', 'end 102']);
      });
    });

    it('should pass a handler failure to the bot error handler and go on', async () => {
      const failure = new Error('handler failed');
      handleUpdate.mockRejectedValueOnce(failure);
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        enqueueUpdate(FIRST_ID, privateMessage(101));
        enqueueUpdate(FIRST_ID, privateMessage(102));

        await vi.waitFor(() => {
          expect(handled).toEqual([102]);
        });
        await settle();
        expect(onBotError).toHaveBeenCalledTimes(1);
        expect(onBotError.mock.calls[0]?.[0].error).toBe(failure);
        expect(onBotError.mock.calls[0]?.[0].ctx.update.update_id).toBe(101);
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('should report a failing error handler without the bot token', async () => {
      const failure = new Error('handler failed');
      handleUpdate.mockRejectedValueOnce(failure);
      onBotError.mockImplementation((error: BotError) => {
        throw error;
      });
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        enqueueUpdate(FIRST_ID, privateMessage(101));
        enqueueUpdate(FIRST_ID, privateMessage(102));

        await vi.waitFor(() => {
          expect(handled).toEqual([102]);
        });
        await settle();
        expect(captureError).toHaveBeenCalledWith(failure, {
          action: 'handleWebhookUpdate',
          projectId: 1,
          connectionId: FIRST_ID,
          updateId: 101,
        });
        expect(logger.error).toHaveBeenCalledWith(
          { projectId: 1, connectionId: FIRST_ID, updateId: 101, error: failure },
          'Could not handle webhook update'
        );
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });
  });

  describe('enqueueUpdate when reporting fails', () => {
    it('should keep the queue going when reporting the failure fails too', async () => {
      const handled: number[] = [];
      const failure = new Error('handler failed');
      const loggerFailure = new Error('log stream closed');
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use((ctx) => {
          if (ctx.update.update_id === 101) {
            throw failure;
          }
          handled.push(ctx.update.update_id);
        });
        instance.catch((error) => {
          throw error;
        });
      });
      vi.mocked(logger.error).mockImplementationOnce(() => {
        throw loggerFailure;
      });
      await startBots();
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        enqueueUpdate(FIRST_ID, privateMessage(101));
        enqueueUpdate(FIRST_ID, privateMessage(102));

        await vi.waitFor(() => {
          expect(handled).toEqual([102]);
        });
        await settle();
        expect(captureError).toHaveBeenCalledWith(loggerFailure, {
          action: 'webhookQueue',
          projectId: 1,
          connectionId: FIRST_ID,
          updateId: 101,
        });
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });
  });

  describe('getSupportDesk', () => {
    it('should expose a newly linked group to the running bot without restarting it', async () => {
      await startBots();
      const running = getProjectBot(2);
      const scope = vi.mocked(registerHandlers).mock.calls.find(([, project]) => project.projectId === 2)?.[1];

      setProjectGroup(2, -1002000000002);

      expect(getProjectBot(2)).toBe(running);
      expect(scope?.groupId).toBe(-1002000000002);
      expect(getSupportDesk(2)?.groupId).toBe(-1002000000002);
      expect(Api.prototype.getMe).toHaveBeenCalledTimes(2);
    });

    it('should give the bot and the support group of the project', async () => {
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        { ...connection(1, FIRST_ID), groupId: -1001000000001n },
        { ...connection(2, SECOND_ID), groupId: -1002000000002n },
      ]);
      await startBots();

      expect(getSupportDesk(2)).toEqual({
        api: getProjectBot(2)?.api,
        projectId: 2,
        groupId: -1002000000002,
      });
    });

    it('should give nothing for a project without a support group', async () => {
      await startBots();

      expect(getProjectBot(2)).not.toBeNull();
      expect(getSupportDesk(2)).toBeNull();
    });

    it('should give nothing for a project whose bot is not running', async () => {
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        { ...connection(1, FIRST_ID), groupId: -1001000000001n },
      ]);
      await startBots();

      expect(getSupportDesk(2)).toBeNull();
    });
  });

  describe('stopBots', () => {
    it('should wait for queued updates before forgetting the bots', async () => {
      const slow = deferred();
      let finished = false;
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use(async () => {
          await slow.promise;
          finished = true;
        });
      });
      await startBots();
      enqueueUpdate(FIRST_ID, privateMessage(101));

      const stopping = stopBots();
      await settle();
      expect(finished).toBe(false);
      slow.resolve();
      await stopping;

      expect(finished).toBe(true);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('should stop waiting after the limit and report the dropped updates', async () => {
      const never = deferred();
      vi.mocked(registerHandlers).mockImplementation((instance) => {
        instance.use(() => never.promise);
      });
      await startBots();
      enqueueUpdate(FIRST_ID, privateMessage(101));
      enqueueUpdate(FIRST_ID, privateMessage(102));
      enqueueUpdate(SECOND_ID, privateMessage(201));
      vi.useFakeTimers();

      const stopping = stopBots();
      await vi.advanceTimersByTimeAsync(8_000);
      await stopping;

      expect(logger.warn).toHaveBeenCalledWith(
        { dropped: 3 },
        'Stopped before all webhook updates were handled'
      );
      expect(getProjectBot(1)).toBeNull();
      never.resolve();
    });

    it('should keep webhooks in place and forget the bots', async () => {
      await startBots();

      await stopBots();

      expect(Api.prototype.deleteWebhook).not.toHaveBeenCalled();
      expect(getProjectBot(1)).toBeNull();
      expect(findWebhookTarget(FIRST_ID)).toBeNull();
    });

    it('should stop polling', async () => {
      env.BOT_UPDATES_MODE = 'polling';
      vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
        connection(1, FIRST_ID),
      ]);
      vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);
      vi.spyOn(Bot.prototype, 'isRunning').mockReturnValue(true);
      const stop = vi.spyOn(Bot.prototype, 'stop').mockResolvedValue(undefined);
      await startBots();

      await stopBots();

      expect(stop).toHaveBeenCalledTimes(1);
    });
  });
});
