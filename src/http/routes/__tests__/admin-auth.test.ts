import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import type { Account } from '../../../generated/prisma/client.js';
import { createFakeRedis, type FakeRedis } from '../../../services/__tests__/fake-redis.js';

const { env, redisRef } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as 'test' | 'production',
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
  },
  redisRef: { current: null as unknown },
}));

vi.mock('../../../config/env.js', () => ({ env }));
vi.mock('../../../config/redis-client.js', () => ({ getRedisClient: () => redisRef.current }));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../db/repositories/account.repository.js', () => ({
  normalizeTgUsername: (name: string) => name.replace(/^@/, '').toLowerCase(),
  accountRepository: {
    findById: vi.fn(),
    findByTgUserId: vi.fn(),
    findInvitationByTgUsername: vi.fn(),
    create: vi.fn(),
    updateTgUserId: vi.fn(),
    updateStatus: vi.fn(),
    recordLogin: vi.fn(),
    updateProfile: vi.fn(),
  },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
// Маршруты проектов: бот проекта для вложений владельца и остановка бота при удалении
vi.mock('../../../bot/bot-registry.js', () => ({ getProjectBot: vi.fn(), stopProjectBot: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { decideLogin, openLoginLink } from '../../../services/admin-login.service.js';
import { checkKeyRateLimit } from '../../../services/rate-limit.service.js';
import { getServiceBot } from '../../../bot/service-bot.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { captureError } from '../../../config/sentry.js';
import { logger } from '../../../utils/logger.js';

function account(overrides: Partial<Account>): Account {
  return {
    id: 4,
    tgUserId: 555n,
    tgUsername: 'owner_name',
    name: 'Иван',
    status: 'APPROVED',
    requestSite: null,
    requestNote: null,
    lastLoginAt: new Date('2026-12-10T10:00:00Z'),
    projectLimit: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

const OWNER = { id: 555, username: 'owner_name', firstName: 'Иван' };

/** Значение cookie из ответа по имени */
function cookieFrom(response: LightMyRequestResponse, name: string): string | null {
  const header = response.headers['set-cookie'];
  const all = Array.isArray(header) ? header : header ? [header] : [];
  const line = all.find((cookie) => cookie.startsWith(`${name}=`));
  return line ? (line.split(';')[0]?.slice(name.length + 1) ?? null) : null;
}

function setCookieLines(response: LightMyRequestResponse): string[] {
  const header = response.headers['set-cookie'];
  return Array.isArray(header) ? header : header ? [header] : [];
}

describe('admin-auth', () => {
  let redis: FakeRedis;
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.NODE_ENV = 'test';
    redis = createFakeRedis();
    redisRef.current = redis;
    vi.mocked(checkKeyRateLimit).mockResolvedValue({
      allowed: true,
      remaining: 9,
      resetInSeconds: 60,
    });
    vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(account({}));
    vi.mocked(accountRepository.recordLogin).mockResolvedValue(account({}));
    vi.mocked(accountRepository.findById).mockResolvedValue(account({}));
    vi.mocked(getServiceBot).mockReturnValue({} as never);
    app = Fastify({ trustProxy: 1 });
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  function startLogin() {
    return app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0', 'x-forwarded-for': '203.0.113.5' },
    });
  }

  function status(waitSecret: string | null) {
    return app.inject({
      method: 'GET',
      url: '/api/admin/auth/login/status',
      headers: waitSecret === null ? {} : { cookie: `admin_login_wait=${waitSecret}` },
    });
  }

  function me(sessionToken: string | null) {
    return app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: sessionToken === null ? {} : { cookie: `admin_session=${sessionToken}` },
    });
  }

  /** Весь вход: ссылка, «Старт» и «Войти» в боте, опрос страницы; возвращает токен сессии */
  async function signIn(): Promise<string> {
    const login = await startLogin();
    const token = login.json<{ data: { link: string } }>().data.link.split('login_')[1] ?? '';
    const opened = await openLoginLink(token, 555n);
    if (opened.status !== 'opened') throw new Error('link was not opened');
    await decideLogin(opened.request.requestId, OWNER, 'confirm');
    const confirmed = await status(cookieFrom(login, 'admin_login_wait'));
    return cookieFrom(confirmed, 'admin_session') ?? '';
  }

  describe('POST /api/admin/auth/login', () => {
    it('should return a bot link and keep the wait secret in an http-only cookie', async () => {
      const response = await startLogin();

      expect(response.statusCode).toBe(200);
      const body = response.json<{
        success: boolean;
        data: { link: string; expiresInSeconds: number };
      }>();
      expect(body.success).toBe(true);
      expect(body.data.link).toMatch(
        /^https:\/\/t\.me\/service_bot\?start=login_[A-Za-z0-9_-]{43}$/
      );
      expect(body.data.expiresInSeconds).toBe(300);
      expect(JSON.stringify(body)).not.toContain(cookieFrom(response, 'admin_login_wait') ?? '-');
      expect(setCookieLines(response)[0]).toMatch(
        /^admin_login_wait=[A-Za-z0-9_-]{43}; Path=\/api\/admin\/auth; Max-Age=300; HttpOnly; SameSite=Strict$/
      );
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('should limit links by client IP', async () => {
      vi.mocked(checkKeyRateLimit).mockResolvedValue({
        allowed: false,
        remaining: 0,
        resetInSeconds: 40,
      });

      const response = await startLogin();

      expect(response.statusCode).toBe(429);
      expect(checkKeyRateLimit).toHaveBeenCalledWith('admin-login:203.0.113.5', {
        maxRequests: 10,
        windowSeconds: 60,
      });
      expect(redis.store.size).toBe(0);
    });

    it('should limit links by the address our proxy saw, not by what the client claims', async () => {
      await app.inject({
        method: 'POST',
        url: '/api/admin/auth/login',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '192.0.2.99, 203.0.113.5' },
      });

      expect(checkKeyRateLimit).toHaveBeenCalledWith(
        'admin-login:203.0.113.5',
        expect.anything()
      );
    });

    it('should answer 503 and give no link while the service bot is not running', async () => {
      vi.mocked(getServiceBot).mockReturnValue(null);

      const response = await startLogin();

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'SERVICE_BOT_UNAVAILABLE',
          message: 'Sign-in via Telegram is temporarily unavailable, try again later',
        },
      });
      expect(setCookieLines(response)).toEqual([]);
      expect(redis.store.size).toBe(0);
    });

    it('should answer 503 with a clear error when Redis is unavailable', async () => {
      const failure = new Error('Connection is closed.');
      vi.spyOn(redis, 'set').mockRejectedValue(failure);

      const response = await startLogin();

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Sign-in service is temporarily unavailable, try again in a minute',
        },
      });
      expect(captureError).toHaveBeenCalledWith(failure, { action: 'createAdminLogin' });
    });
  });

  describe('GET /api/admin/auth/login/status', () => {
    it('should report waiting, then opened', async () => {
      const login = await startLogin();
      const waitSecret = cookieFrom(login, 'admin_login_wait');

      expect((await status(waitSecret)).json()).toEqual({
        success: true,
        data: { status: 'waiting' },
      });
      const token = login.json<{ data: { link: string } }>().data.link.split('login_')[1] ?? '';
      await openLoginLink(token, 555n);
      expect((await status(waitSecret)).json()).toEqual({
        success: true,
        data: { status: 'opened' },
      });
    });

    it('should start a 30 day session cookie once the login is confirmed', async () => {
      const login = await startLogin();
      const token = login.json<{ data: { link: string } }>().data.link.split('login_')[1] ?? '';
      const opened = await openLoginLink(token, 555n);
      if (opened.status !== 'opened') throw new Error('link was not opened');
      await decideLogin(opened.request.requestId, OWNER, 'confirm');

      const response = await status(cookieFrom(login, 'admin_login_wait'));

      expect(response.json()).toEqual({ success: true, data: { status: 'confirmed' } });
      const lines = setCookieLines(response);
      expect(lines).toContain(
        'admin_login_wait=; Path=/api/admin/auth; Max-Age=0; HttpOnly; SameSite=Strict'
      );
      expect(lines.find((line) => line.startsWith('admin_session='))).toMatch(
        /^admin_session=[A-Za-z0-9_-]{43}; Path=\/api\/admin; Max-Age=2592000; HttpOnly; SameSite=Strict$/
      );
      expect(logger.info).toHaveBeenCalledWith({ accountId: 4 }, 'Admin session started');
    });

    it('should not start a second session from the same login', async () => {
      const login = await startLogin();
      const token = login.json<{ data: { link: string } }>().data.link.split('login_')[1] ?? '';
      const opened = await openLoginLink(token, 555n);
      if (opened.status !== 'opened') throw new Error('link was not opened');
      await decideLogin(opened.request.requestId, OWNER, 'confirm');
      await status(cookieFrom(login, 'admin_login_wait'));

      const again = await status(cookieFrom(login, 'admin_login_wait'));

      expect(again.json()).toEqual({ success: true, data: { status: 'expired' } });
      expect(cookieFrom(again, 'admin_session')).toBeNull();
    });

    it('should report "not me" and give no session', async () => {
      const login = await startLogin();
      const token = login.json<{ data: { link: string } }>().data.link.split('login_')[1] ?? '';
      const opened = await openLoginLink(token, 555n);
      if (opened.status !== 'opened') throw new Error('link was not opened');
      await decideLogin(opened.request.requestId, OWNER, 'reject');

      const response = await status(cookieFrom(login, 'admin_login_wait'));

      expect(response.json()).toEqual({ success: true, data: { status: 'rejected' } });
      expect(cookieFrom(response, 'admin_session')).toBeNull();
    });

    it('should report expired without a wait cookie', async () => {
      const response = await status(null);

      expect(response.json()).toEqual({ success: true, data: { status: 'expired' } });
    });

    it('should answer 503 when Redis is unavailable', async () => {
      vi.spyOn(redis, 'get').mockRejectedValue(new Error('Connection is closed.'));

      expect((await status('d'.repeat(43))).statusCode).toBe(503);
    });
  });

  describe('GET /api/admin/me', () => {
    it('should show the signed-in account and its role', async () => {
      const session = await signIn();

      const response = await me(session);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          account: {
            id: 4,
            tgUserId: '555',
            tgUsername: 'owner_name',
            name: 'Иван',
            status: 'APPROVED',
            lastLoginAt: '2026-12-10T10:00:00.000Z',
            requestSite: null,
            requestNote: null,
          },
          role: 'owner',
        },
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('should show a pending application its status', async () => {
      vi.mocked(accountRepository.recordLogin).mockResolvedValue(account({ status: 'PENDING' }));
      vi.mocked(accountRepository.findById).mockResolvedValue(account({ status: 'PENDING' }));
      const session = await signIn();

      const response = await me(session);

      expect(response.statusCode).toBe(200);
      expect(response.json<{ data: { account: { status: string } } }>().data.account.status).toBe(
        'PENDING'
      );
    });

    it('should refuse without a session', async () => {
      expect((await me(null)).statusCode).toBe(401);
    });
  });

  describe('POST /api/admin/auth/logout', () => {
    it('should end the session in Redis and in the browser', async () => {
      const session = await signIn();

      const response = await app.inject({
        method: 'POST',
        url: '/api/admin/auth/logout',
        headers: { cookie: `admin_session=${session}` },
      });

      expect(response.statusCode).toBe(200);
      expect(setCookieLines(response)[0]).toContain('admin_session=; Path=/api/admin; Max-Age=0');
      expect((await me(session)).statusCode).toBe(401);
    });

    it('should succeed without a session', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/admin/auth/logout' });

      expect(response.statusCode).toBe(200);
    });

    it('should answer 503 when Redis is unavailable', async () => {
      vi.spyOn(redis, 'del').mockRejectedValue(new Error('Connection is closed.'));

      const response = await app.inject({
        method: 'POST',
        url: '/api/admin/auth/logout',
        headers: { cookie: `admin_session=${'e'.repeat(43)}` },
      });

      expect(response.statusCode).toBe(503);
    });
  });
});
