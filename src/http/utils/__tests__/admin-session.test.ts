import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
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

import {
  buildCookie,
  getAdminSession,
  readCookie,
  requireAdminSession,
  sessionCookie,
} from '../admin-session.js';
import { createAdminSession, touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { captureError } from '../../../config/sentry.js';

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

describe('admin-session', () => {
  let redis: FakeRedis;
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.NODE_ENV = 'test';
    redis = createFakeRedis();
    redisRef.current = redis;
    vi.mocked(accountRepository.findById).mockResolvedValue(account({}));
    app = Fastify();
    app.decorateRequest('adminSession', null);
    app.get('/api/admin/probe', { preHandler: requireAdminSession }, async (request) => {
      const session = getAdminSession(request);
      return { accountId: session.account.id, role: session.role };
    });
    app.get(
      '/api/admin/application',
      { preHandler: requireAdminSession, config: { allowPending: true } },
      async (request) => ({ status: getAdminSession(request).account.status })
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  function probe(cookie?: string) {
    return app.inject({
      method: 'GET',
      url: '/api/admin/probe',
      headers: cookie === undefined ? {} : { cookie },
    });
  }

  describe('readCookie', () => {
    it('should find a cookie among others', () => {
      expect(readCookie('a=1; admin_session=xyz; b=2', 'admin_session')).toBe('xyz');
    });

    it('should not confuse a cookie whose name ends the same way', () => {
      expect(readCookie('not_admin_session=evil', 'admin_session')).toBeNull();
    });

    it('should return null without a header', () => {
      expect(readCookie(undefined, 'admin_session')).toBeNull();
    });
  });

  describe('buildCookie', () => {
    it('should make a strict http-only cookie limited to its path', () => {
      expect(buildCookie('n', 'v', { path: '/api/admin', maxAgeSeconds: 60 })).toBe(
        'n=v; Path=/api/admin; Max-Age=60; HttpOnly; SameSite=Strict'
      );
    });

    it('should require HTTPS in production', () => {
      env.NODE_ENV = 'production';

      expect(sessionCookie('t')).toBe(
        'admin_session=t; Path=/api/admin; Max-Age=2592000; HttpOnly; SameSite=Strict; Secure'
      );
    });
  });

  describe('requireAdminSession', () => {
    it('should let a live session through with the account and its role', async () => {
      const token = await createAdminSession(4);

      const response = await probe(`admin_session=${token}`);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ accountId: 4, role: 'owner' });
      expect(response.headers['set-cookie']).toBe(sessionCookie(token));
    });

    it('should give the service owner role by Telegram number', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(account({ tgUserId: 111n }));
      const token = await createAdminSession(4);

      const response = await probe(`admin_session=${token}`);

      expect(response.json()).toEqual({ accountId: 4, role: 'service_owner' });
    });

    it('should refuse a pending application on a route that does not allow it', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(account({ status: 'PENDING' }));
      const token = await createAdminSession(4);

      const response = await probe(`admin_session=${token}`);

      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'ACCOUNT_NOT_APPROVED',
          message: 'Your application has not been approved yet',
        },
      });
      expect(await touchAdminSession(token)).toBe(4);
    });

    it('should let a pending application through where the route allows it', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(account({ status: 'PENDING' }));
      const token = await createAdminSession(4);

      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/application',
        headers: { cookie: `admin_session=${token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'PENDING' });
    });

    it('should let the service owner through whatever the account status', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(
        account({ tgUserId: 111n, status: 'PENDING' })
      );
      const token = await createAdminSession(4);

      const response = await probe(`admin_session=${token}`);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ accountId: 4, role: 'service_owner' });
    });

    it('should refuse a request without a session cookie', async () => {
      const response = await probe();

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Sign in required' },
      });
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('should refuse an unknown session and clear its cookie', async () => {
      const response = await probe(`admin_session=${'c'.repeat(43)}`);

      expect(response.statusCode).toBe(401);
      expect(response.headers['set-cookie']).toContain(
        'admin_session=; Path=/api/admin; Max-Age=0'
      );
    });

    it('should close the session of a blocked account', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(account({ status: 'BLOCKED' }));
      const token = await createAdminSession(4);

      const response = await probe(`admin_session=${token}`);

      expect(response.statusCode).toBe(401);
      expect(await touchAdminSession(token)).toBeNull();
    });

    it('should close the session of a removed account', async () => {
      vi.mocked(accountRepository.findById).mockResolvedValue(null);
      const token = await createAdminSession(4);

      expect((await probe(`admin_session=${token}`)).statusCode).toBe(401);
    });

    it('should answer 503 when Redis is unavailable', async () => {
      const failure = new Error('Connection is closed.');
      vi.spyOn(redis, 'getex').mockRejectedValue(failure);

      const response = await probe(`admin_session=${'c'.repeat(43)}`);

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }) as unknown,
        })
      );
      expect(captureError).toHaveBeenCalledWith(failure, { action: 'checkAdminSession' });
    });
  });

  describe('getAdminSession', () => {
    it('should fail loudly on a route without the hook', async () => {
      await app.close();
      app = Fastify();
      app.decorateRequest('adminSession', null);
      app.get('/naked', async (request) => getAdminSession(request));

      const response = await app.inject({ method: 'GET', url: '/naked' });

      expect(response.statusCode).toBe(500);
    });
  });
});
