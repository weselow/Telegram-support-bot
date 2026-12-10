import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { Api, type Context } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';

const { env } = vi.hoisted(() => ({
  env: {
    BOT_TOKEN: '1:token',
    SUPPORT_GROUP_ID: '-1001234567890',
    BOT_UPDATES_MODE: 'webhook' as 'webhook' | 'polling',
    SUPPORT_DOMAIN: 'support.example.com',
  },
}));

vi.mock('../../../config/env.js', () => ({ env }));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: {
    findStartable: vi.fn(),
    getBotToken: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../../../bot/handlers/start.js', () => ({ startHandler: vi.fn() }));
vi.mock('../../../bot/handlers/message.js', () => ({ privateMessageHandler: vi.fn() }));
vi.mock('../../../bot/handlers/support.js', () => ({ supportMessageHandler: vi.fn() }));
vi.mock('../../../bot/handlers/callback.js', () => ({ callbackHandler: vi.fn() }));
vi.mock('../../../bot/handlers/edit.js', () => ({
  privateEditHandler: vi.fn(),
  supportEditHandler: vi.fn(),
}));
vi.mock('../../../bot/handlers/private-callback.js', () => ({ privateCallbackHandler: vi.fn() }));
vi.mock('../../../bot/handlers/phone.js', () => ({ contactHandler: vi.fn() }));
vi.mock('../../../bot/handlers/history.js', () => ({ historyHandler: vi.fn() }));

import { telegramWebhookRoute } from '../telegram-webhook.js';
import { startBots, stopBots } from '../../../bot/bot-registry.js';
import { telegramConnectionRepository } from '../../../db/repositories/telegram-connection.repository.js';
import { privateMessageHandler } from '../../../bot/handlers/message.js';
import { logger } from '../../../utils/logger.js';
import { captureError } from '../../../config/sentry.js';

const FIRST_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_ID = '22222222-2222-4222-8222-222222222222';
const FIRST_SECRET = 'a'.repeat(64);
const SECOND_SECRET = 'b'.repeat(64);

function connection(projectId: number, id: string, webhookSecret: string) {
  return {
    id,
    projectId,
    botId: BigInt(projectId),
    botUsername: `bot_${String(projectId)}`,
    botName: null,
    botTokenEncrypted: 'v1:cipher',
    webhookSecret,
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

function privateMessage(updateId: number, text: string) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1765350000,
      chat: { id: 555, type: 'private', first_name: 'Посетитель' },
      from: { id: 555, is_bot: false, first_name: 'Посетитель' },
      text,
    },
  };
}

describe('telegram-webhook', () => {
  let fastify: FastifyInstance;
  /** Номер бота, который принял сообщение, и его текст */
  let received: { botId: number; text: string | undefined }[];

  beforeEach(async () => {
    vi.clearAllMocks();
    env.BOT_UPDATES_MODE = 'webhook';
    received = [];
    vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
      connection(1, FIRST_ID, FIRST_SECRET),
      connection(2, SECOND_ID, SECOND_SECRET),
    ]);
    vi.mocked(telegramConnectionRepository.getBotToken).mockImplementation((projectId) =>
      Promise.resolve(`${String(projectId)}:token`)
    );
    vi.spyOn(Api.prototype, 'getMe').mockImplementation(function (this: Api) {
      return Promise.resolve(botInfo(Number(this.token.split(':')[0])));
    });
    vi.spyOn(Api.prototype, 'getWebhookInfo').mockResolvedValue({
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
    });
    vi.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
    vi.mocked(privateMessageHandler).mockImplementation((ctx: Context) => {
      received.push({ botId: ctx.me.id, text: ctx.message?.text });
      return Promise.resolve();
    });

    await startBots();
    fastify = Fastify();
    telegramWebhookRoute(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
    await stopBots();
    vi.restoreAllMocks();
  });

  function post(connectionId: string, secret: string | undefined, body: unknown) {
    return fastify.inject({
      method: 'POST',
      url: `/telegram/webhook/${connectionId}`,
      headers: secret === undefined ? {} : { 'x-telegram-bot-api-secret-token': secret },
      payload: body as Record<string, unknown>,
    });
  }

  describe('POST /telegram/webhook/:connectionId', () => {
    it('should hand updates of two bots each to its own bot handlers', async () => {
      const first = await post(FIRST_ID, FIRST_SECRET, privateMessage(101, 'первому'));
      const second = await post(SECOND_ID, SECOND_SECRET, privateMessage(201, 'второму'));

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(received).toEqual([
          { botId: 1, text: 'первому' },
          { botId: 2, text: 'второму' },
        ]);
      });
    });

    it('should answer 200 before the update is handled and keep the order', async () => {
      let release: () => void = () => undefined;
      const slow = new Promise<void>((done) => {
        release = done;
      });
      vi.mocked(privateMessageHandler).mockImplementation(async (ctx: Context) => {
        if (ctx.message?.text === 'долгое') {
          await slow;
        }
        received.push({ botId: ctx.me.id, text: ctx.message?.text });
      });

      const first = await post(FIRST_ID, FIRST_SECRET, privateMessage(106, 'долгое'));
      const second = await post(FIRST_ID, FIRST_SECRET, privateMessage(107, 'следом'));

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(received).toEqual([]);
      release();
      await vi.waitFor(() => {
        expect(received.map((item) => item.text)).toEqual(['долгое', 'следом']);
      });
    });

    it('should answer 200 to a failing update, report it once and go on', async () => {
      const failure = new Error('handler failed');
      vi.mocked(privateMessageHandler).mockRejectedValueOnce(failure);
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        const failed = await post(FIRST_ID, FIRST_SECRET, privateMessage(108, 'упадёт'));
        const next = await post(FIRST_ID, FIRST_SECRET, privateMessage(109, 'дойдёт'));

        expect(failed.statusCode).toBe(200);
        expect(next.statusCode).toBe(200);
        await vi.waitFor(() => {
          expect(received).toEqual([{ botId: 1, text: 'дойдёт' }]);
        });
        await new Promise((done) => setImmediate(done));
        expect(captureError).toHaveBeenCalledTimes(1);
        expect(captureError).toHaveBeenCalledWith(failure, {
          projectId: 1,
          connectionId: FIRST_ID,
          updateId: 108,
          action: 'unknownError',
        });
        expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('1:token');
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('should answer 503 when the queue of the bot is full', async () => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((done) => {
        release = done;
      });
      vi.mocked(privateMessageHandler).mockImplementation(() => held);

      const responses = await Promise.all(
        Array.from({ length: 1001 }, (_item, index) =>
          post(FIRST_ID, FIRST_SECRET, privateMessage(1000 + index, 'много'))
        )
      );

      const codes = responses.map((response) => response.statusCode);
      expect(codes.filter((code) => code === 200)).toHaveLength(1000);
      expect(codes.filter((code) => code === 503)).toHaveLength(1);
      expect(logger.warn).toHaveBeenCalledWith(
        { projectId: 1, connectionId: FIRST_ID, pending: 1000 },
        'Webhook queue is full, update refused'
      );
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.anything(),
        'Webhook update arrived while bots are stopping'
      );
      release();
    });

    it('should check the secret before reading the body', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: `/telegram/webhook/${FIRST_ID}`,
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': SECOND_SECRET,
        },
        payload: '{not json',
      });

      expect(response.statusCode).toBe(401);
    });

    it('should reject a body that is not an update', async () => {
      const response = await post(FIRST_ID, FIRST_SECRET, { hello: 'world' });

      expect(response.statusCode).toBe(400);
      expect(privateMessageHandler).not.toHaveBeenCalled();
    });

    it('should reject a connection id that is not a uuid without logging it', async () => {
      const junk = 'not-a-uuid-' + 'x'.repeat(40);

      const response = await post(junk, FIRST_SECRET, privateMessage(110, 'мусор'));

      expect(response.statusCode).toBe(401);
      expect(response.body).toBe('');
      expect(logger.warn).toHaveBeenCalledWith('Webhook for malformed connection id rejected');
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(junk);
    });

    it('should reject a secret of another bot with a bare 401 and not log the secret', async () => {
      const response = await post(FIRST_ID, SECOND_SECRET, privateMessage(102, 'чужой'));

      expect(response.statusCode).toBe(401);
      expect(response.body).toBe('');
      expect(privateMessageHandler).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { connectionId: FIRST_ID, projectId: 1 },
        'Webhook with wrong secret rejected'
      );
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(SECOND_SECRET);
    });

    it.each([
      ['missing', undefined],
      ['shorter', FIRST_SECRET.slice(1)],
      ['empty', ''],
    ])('should reject a %s secret', async (_name, secret) => {
      const response = await post(FIRST_ID, secret, privateMessage(103, 'без секрета'));

      expect(response.statusCode).toBe(401);
      expect(privateMessageHandler).not.toHaveBeenCalled();
    });

    it('should reject an unknown connection the same way as a wrong secret', async () => {
      const response = await post(
        '33333333-3333-4333-8333-333333333333',
        FIRST_SECRET,
        privateMessage(104, 'никому')
      );

      expect(response.statusCode).toBe(401);
      expect(response.body).toBe('');
      expect(privateMessageHandler).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { connectionId: '33333333-3333-4333-8333-333333333333' },
        'Webhook for unknown connection rejected'
      );
    });

    it('should accept nothing by webhook when the app polls', async () => {
      env.BOT_UPDATES_MODE = 'polling';

      const response = await post(FIRST_ID, FIRST_SECRET, privateMessage(105, 'опрос'));

      expect(response.statusCode).toBe(401);
      expect(privateMessageHandler).not.toHaveBeenCalled();
    });
  });
});
