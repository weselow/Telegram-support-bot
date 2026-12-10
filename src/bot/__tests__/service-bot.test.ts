import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Api, Bot, GrammyError } from 'grammy';
import type { Update, UserFromGetMe } from 'grammy/types';
import type { Account } from '../../generated/prisma/client.js';
import { createFakeRedis, type FakeRedis } from '../../services/__tests__/fake-redis.js';

const { env, redisRef } = vi.hoisted(() => ({
  env: {
    BOT_UPDATES_MODE: 'webhook' as 'webhook' | 'polling',
    SUPPORT_DOMAIN: 'support.example.com',
    SERVICE_BOT_TOKEN: '987654321:service-token',
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
    TOKEN_ENCRYPTION_KEY: 'aW50ZWdyYXRpb24tdGVzdC1rZXktMzItYnl0ZXMtLS0=',
    DISPLAY_TIMEZONE: 'Europe/Saratov',
  },
  redisRef: { current: null as unknown },
}));

vi.mock('../../config/env.js', () => ({ env }));
vi.mock('../../config/redis-client.js', () => ({ getRedisClient: () => redisRef.current }));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../services/admin-account.service.js', () => ({ resolveLoginAccount: vi.fn() }));

import {
  enqueueServiceUpdate,
  getServiceBot,
  isServiceWebhookOpen,
  serviceWebhookSecret,
  setServiceWebhook,
  startServiceBot,
  stopServiceBot,
} from '../service-bot.js';
import { describeUserAgent } from '../handlers/service-login.js';
import { createLoginRequest, readLoginStatus } from '../../services/admin-login.service.js';
import { resolveLoginAccount } from '../../services/admin-account.service.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

const OWNER_ID = 555;
const STRANGER_ID = 666;
const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const SERVICE_BOT_INFO: UserFromGetMe = {
  id: 987654321,
  is_bot: true,
  first_name: 'Сервис',
  username: 'service_bot',
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

function account(overrides: Partial<Account>): Account {
  return {
    id: 4,
    tgUserId: BigInt(OWNER_ID),
    tgUsername: 'owner_name',
    name: 'Иван',
    status: 'APPROVED',
    requestSite: null,
    requestNote: null,
    lastLoginAt: null,
    projectLimit: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

let updateId = 0;

function privateText(text: string, userId = OWNER_ID): Update {
  updateId += 1;
  const isCommand = text.startsWith('/');
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1765350000,
      chat: { id: userId, type: 'private', first_name: 'Иван' },
      from: { id: userId, is_bot: false, first_name: 'Иван', username: 'owner_name' },
      text,
      ...(isCommand
        ? {
            entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]?.length ?? 0 }],
          }
        : {}),
    },
  };
}

function buttonPress(data: string, userId = OWNER_ID): Update {
  updateId += 1;
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${String(updateId)}`,
      chat_instance: 'chat',
      from: { id: userId, is_bot: false, first_name: 'Иван' },
      data,
      message: {
        message_id: 77,
        date: 1765350000,
        chat: { id: userId, type: 'private', first_name: 'Иван' },
        text: 'Войти в кабинет?',
      },
    },
  };
}

function lastReply(): { text: string; options: unknown } {
  const calls = vi.mocked(Api.prototype.sendMessage).mock.calls;
  const call = calls[calls.length - 1];
  return { text: String(call?.[1]), options: call?.[2] };
}

function lastEdit(): string {
  const calls = vi.mocked(Api.prototype.editMessageText).mock.calls;
  return String(calls[calls.length - 1]?.[2]);
}

/** Кнопки последнего ответа бота: [текст, callback_data] */
function lastButtons(): [string, string][] {
  const options = lastReply().options as {
    reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
  };
  return (options.reply_markup?.inline_keyboard.flat() ?? []).map((b) => [b.text, b.callback_data]);
}

async function send(update: Update): Promise<void> {
  const bot = getServiceBot();
  if (!bot) throw new Error('service bot is not running');
  await bot.handleUpdate(update);
}

/** Страница создала вход, владелец нажал «Старт»; возвращает данные кнопки «Войти» и секрет ожидания */
async function openLogin(): Promise<{ ok: string; no: string; waitSecret: string }> {
  const created = await createLoginRequest({ ip: '203.0.113.5', userAgent: CHROME_ON_WINDOWS });
  const token = created.link.split('start=')[1] ?? '';
  await send(privateText(`/start ${token}`));
  const [ok, no] = lastButtons();
  return { ok: ok?.[1] ?? '', no: no?.[1] ?? '', waitSecret: created.waitSecret };
}

describe('service-bot', () => {
  let redis: FakeRedis;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.BOT_UPDATES_MODE = 'webhook';
    redis = createFakeRedis();
    redisRef.current = redis;
    vi.mocked(resolveLoginAccount).mockResolvedValue(account({}));
    vi.spyOn(Api.prototype, 'getMe').mockResolvedValue(SERVICE_BOT_INFO);
    vi.spyOn(Api.prototype, 'sendMessage').mockResolvedValue({} as never);
    vi.spyOn(Api.prototype, 'editMessageText').mockResolvedValue({} as never);
    vi.spyOn(Api.prototype, 'answerCallbackQuery').mockResolvedValue(true);
    vi.spyOn(Api.prototype, 'getWebhookInfo').mockResolvedValue({
      url: '',
      has_custom_certificate: false,
      pending_update_count: 0,
    });
    vi.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
    await startServiceBot();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await stopServiceBot();
    vi.restoreAllMocks();
  });

  describe('serviceWebhookSecret', () => {
    it('should derive a stable secret Telegram accepts from the encryption key', () => {
      const secret = serviceWebhookSecret();

      expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(serviceWebhookSecret()).toBe(secret);
      expect(secret).not.toContain(env.TOKEN_ENCRYPTION_KEY);
    });
  });

  describe('startServiceBot', () => {
    it('should keep the app running without the service bot when Telegram is unreachable', async () => {
      await stopServiceBot();
      const failure = new GrammyError(
        "Call to 'getMe' failed! (401: Unauthorized)",
        { ok: false, error_code: 401, description: 'Unauthorized' },
        'getMe',
        {}
      );
      vi.mocked(Api.prototype.getMe).mockRejectedValue(failure);

      await expect(startServiceBot()).resolves.toBeUndefined();

      expect(getServiceBot()).toBeNull();
      expect(isServiceWebhookOpen()).toBe(false);
      expect(enqueueServiceUpdate(privateText('/start'))).toBe('stopped');
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'startServiceBot',
        bot: 'service',
      });
    });

    it('should poll Telegram in polling mode', async () => {
      await stopServiceBot();
      env.BOT_UPDATES_MODE = 'polling';
      const start = vi.spyOn(Bot.prototype, 'start').mockResolvedValue(undefined);

      await startServiceBot();

      expect(start).toHaveBeenCalledTimes(1);
      expect(isServiceWebhookOpen()).toBe(false);
    });
  });

  describe('setServiceWebhook', () => {
    it('should point Telegram to the service webhook path with the derived secret', async () => {
      await setServiceWebhook();

      expect(Api.prototype.setWebhook).toHaveBeenCalledWith(
        'https://support.example.com/telegram/service-webhook',
        expect.objectContaining({ secret_token: serviceWebhookSecret(), max_connections: 1 }),
        expect.any(AbortSignal)
      );
    });

    it('should set the webhook again even when Telegram reports the same address', async () => {
      vi.mocked(Api.prototype.getWebhookInfo).mockResolvedValue({
        url: 'https://support.example.com/telegram/service-webhook',
        has_custom_certificate: false,
        pending_update_count: 0,
        allowed_updates: [],
        max_connections: 1,
      });

      await setServiceWebhook();

      expect(Api.prototype.setWebhook).toHaveBeenCalledTimes(1);
      expect(Api.prototype.getWebhookInfo).not.toHaveBeenCalled();
    });

    it('should log and report a failure instead of throwing', async () => {
      const failure = new Error('network down');
      vi.mocked(Api.prototype.setWebhook).mockRejectedValue(failure);

      await expect(setServiceWebhook()).resolves.toBeUndefined();

      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'ensureServiceWebhook',
        bot: 'service',
      });
    });

    it('should do nothing in polling mode', async () => {
      env.BOT_UPDATES_MODE = 'polling';

      await setServiceWebhook();

      expect(Api.prototype.setWebhook).not.toHaveBeenCalled();
    });
  });

  describe('enqueueServiceUpdate', () => {
    it('should handle a queued webhook update', async () => {
      expect(enqueueServiceUpdate(privateText('/start'))).toBe('queued');
      await stopServiceBot();

      expect(lastReply().text).toContain('служебный бот');
      expect(enqueueServiceUpdate(privateText('/start'))).toBe('stopped');
    });
  });

  describe('/start', () => {
    it('should explain how to sign in when started without a link', async () => {
      await send(privateText('/start'));

      expect(lastReply().text).toContain('нажмите «Войти через Telegram»');
    });

    it('should explain how to sign in on a start with garbage', async () => {
      await send(privateText('/start hello'));

      expect(lastReply().text).toContain('нажмите «Войти через Telegram»');
    });

    it('should call a login link with a garbage token expired', async () => {
      await send(privateText('/start login_<b>bad</b>'));

      expect(lastReply().text).toContain('Ссылка для входа устарела или неверна');
    });

    it('should ask for confirmation with time, browser and IP instead of letting in at once', async () => {
      await openLogin();

      const reply = lastReply().text;
      expect(reply).toContain('Войти в кабинет?');
      expect(reply).toContain('Chrome, Windows, IP 203.0.113.5');
      expect(reply).toMatch(/Запрос создан \d{2}\.\d{2}\.\d{4}/);
      expect(lastButtons().map(([text]) => text)).toEqual(['Войти', 'Это не я']);
      expect(resolveLoginAccount).not.toHaveBeenCalled();
    });

    it('should refuse an expired link', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const created = await createLoginRequest({ ip: '203.0.113.5', userAgent: null });
      vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1);

      await send(privateText(`/start ${created.link.split('start=')[1] ?? ''}`));

      expect(lastReply().text).toContain('Ссылка для входа устарела');
    });

    it('should refuse the second use of a link', async () => {
      const created = await createLoginRequest({ ip: '203.0.113.5', userAgent: null });
      const start = `/start ${created.link.split('start=')[1] ?? ''}`;
      await send(privateText(start));

      await send(privateText(start, STRANGER_ID));

      expect(lastReply().text).toContain('уже использована');
    });

    it('should apologise and report when Redis is unavailable', async () => {
      const failure = new Error('Connection is closed.');
      vi.spyOn(redis, 'get').mockRejectedValue(failure);

      await send(privateText(`/start login_${'a'.repeat(43)}`));

      expect(lastReply().text).toContain('Не получилось обработать вход');
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'openAdminLoginLink',
        tgUserId: OWNER_ID,
      });
    });
  });

  describe('login buttons', () => {
    it('should confirm the login and let the page in', async () => {
      const { ok, waitSecret } = await openLogin();

      await send(buttonPress(ok));

      expect(lastEdit()).toContain('Вход подтверждён');
      expect(await readLoginStatus(waitSecret)).toEqual(
        expect.objectContaining({ status: 'confirmed', accountId: 4 })
      );
    });

    it('should tell a new applicant that access is pending', async () => {
      vi.mocked(resolveLoginAccount).mockResolvedValue(account({ status: 'PENDING' }));
      const { ok } = await openLogin();

      await send(buttonPress(ok));

      expect(lastEdit()).toContain('Доступа к кабинету пока нет');
    });

    it('should not let a blocked account in and say so', async () => {
      vi.mocked(resolveLoginAccount).mockResolvedValue(account({ status: 'BLOCKED' }));
      const { ok, waitSecret } = await openLogin();

      await send(buttonPress(ok));

      expect(lastEdit()).toContain('Доступ к кабинету закрыт');
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'blocked' });
    });

    it('should kill the link on "not me"', async () => {
      const { no, waitSecret } = await openLogin();

      await send(buttonPress(no));

      expect(lastEdit()).toContain('Вход отклонён');
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'rejected' });
    });

    it('should not accept the button from another person', async () => {
      const { ok, waitSecret } = await openLogin();

      await send(buttonPress(ok, STRANGER_ID));

      expect(Api.prototype.answerCallbackQuery).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          show_alert: true,
          text: expect.stringContaining('только тот') as unknown,
        }),
        undefined
      );
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'opened' });
    });

    it('should answer the second press without deciding again', async () => {
      const { ok, no } = await openLogin();
      await send(buttonPress(no));

      await send(buttonPress(ok));

      expect(lastEdit()).toContain('уже получен');
      expect(resolveLoginAccount).not.toHaveBeenCalled();
    });

    it('should apologise and report when the decision fails', async () => {
      const failure = new Error('Database is down');
      vi.mocked(resolveLoginAccount).mockRejectedValue(failure);
      const { ok } = await openLogin();

      await send(buttonPress(ok));

      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'decideAdminLogin',
        tgUserId: OWNER_ID,
      });
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('other messages', () => {
    it('should explain what the bot is for', async () => {
      await send(privateText('привет'));

      expect(lastReply().text).toContain('служебный бот');
    });

    it('should report a failing handler through bot.catch without the token', async () => {
      const failure = new Error('send failed');
      vi.mocked(Api.prototype.sendMessage).mockRejectedValue(failure);

      enqueueServiceUpdate(privateText('привет'));
      await stopServiceBot();

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ bot: 'service', error: failure }),
        'Service bot update failed'
      );
      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ action: 'serviceBotUpdate' })
      );
    });
  });

  describe('describeUserAgent', () => {
    it.each([
      [null, 'неизвестный браузер'],
      [CHROME_ON_WINDOWS, 'Chrome, Windows'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1', 'Safari, iOS'],
      ['Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0', 'Firefox, Linux'],
      [
        'Mozilla/5.0 (Windows NT 10.0) Chrome/120 YaBrowser/24.1 Safari/537.36',
        'Яндекс Браузер, Windows',
      ],
      ['curl/8.0', 'браузер'],
    ])('should describe %s as %s', (userAgent, expected) => {
      expect(describeUserAgent(userAgent)).toBe(expected);
    });
  });
});
