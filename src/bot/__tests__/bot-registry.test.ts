import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Api, Bot, GrammyError, HttpError } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';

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
    getBotToken: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../bot.js', () => ({
  registerHandlers: vi.fn(),
}));

import {
  ensureWebhook,
  findWebhookTarget,
  getProjectBot,
  removeWebhook,
  startBots,
  stopBots,
} from '../bot-registry.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { registerHandlers } from '../bot.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

const FIRST_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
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
    await stopBots();
    vi.restoreAllMocks();
  });

  describe('startBots', () => {
    it('should start a separate bot with handlers for every startable connection', async () => {
      await startBots();

      const first = getProjectBot(1);
      const second = getProjectBot(2);
      expect(first?.botInfo.id).toBe(1);
      expect(second?.botInfo.id).toBe(2);
      expect(first).not.toBe(second);
      expect(registerHandlers).toHaveBeenCalledWith(first);
      expect(registerHandlers).toHaveBeenCalledWith(second);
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
      ['a network failure', new HttpError('Network request for getMe failed!', new Error('ETIMEDOUT'))],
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

    it('should set the webhook of every started bot in webhook mode', async () => {
      await startBots();

      expect(Api.prototype.setWebhook).toHaveBeenCalledTimes(2);
      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        { secret_token: 'secret-1', allowed_updates: DEFAULT_UPDATES }
      );
    });

    it('should keep running when the webhook cannot be set', async () => {
      const failure = apiError(400, 'Bad Request: bad webhook');
      vi.mocked(Api.prototype.setWebhook).mockRejectedValue(failure);

      await expect(startBots()).resolves.toBeUndefined();

      expect(getProjectBot(1)).not.toBeNull();
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'ensureWebhook',
        projectId: 1,
        connectionId: FIRST_ID,
      });
    });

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
      });

      await ensureWebhook(1);

      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
    });

    it.each([
      ['another address', 'https://old.example.com/telegram/webhook/x', undefined],
      ['another subscription', undefined, ['message']],
    ])('should set the webhook that has %s', async (_name, url, allowedUpdates) => {
      vi.mocked(Api.prototype.getWebhookInfo).mockResolvedValue({
        url: url ?? `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        has_custom_certificate: false,
        pending_update_count: 0,
        ...(allowedUpdates ? { allowed_updates: allowedUpdates } : {}),
      });

      await ensureWebhook(1);

      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        `https://support.example.com/telegram/webhook/${FIRST_ID}`,
        { secret_token: 'secret-1', allowed_updates: DEFAULT_UPDATES }
      );
    });

    it('should refuse a project whose bot is not running', async () => {
      await expect(ensureWebhook(99)).rejects.toThrow('Bot of project 99 is not running');
    });
  });

  describe('removeWebhook', () => {
    it('should delete the webhook of the project bot', async () => {
      await startBots();

      await removeWebhook(2);

      expect(Api.prototype.deleteWebhook).toHaveBeenCalledTimes(1);
    });
  });

  describe('stopBots', () => {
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
