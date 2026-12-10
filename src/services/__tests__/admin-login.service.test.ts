import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Account } from '../../generated/prisma/client.js';
import { createFakeRedis, type FakeRedis } from './fake-redis.js';

const { redisRef } = vi.hoisted(() => ({ redisRef: { current: null as unknown } }));

vi.mock('../../config/redis-client.js', () => ({
  getRedisClient: () => redisRef.current,
}));

vi.mock('../../config/env.js', () => ({
  env: { SERVICE_BOT_USERNAME: 'service_bot', SERVICE_OWNER_TG_IDS: [111n] },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../admin-account.service.js', () => ({
  resolveLoginAccount: vi.fn(),
}));

import {
  createLoginRequest,
  decideLogin,
  openLoginLink,
  readLoginStatus,
} from '../admin-login.service.js';
import { resolveLoginAccount } from '../admin-account.service.js';
import { touchAdminSession } from '../admin-session.service.js';
import { logger } from '../../utils/logger.js';

const OWNER = { id: 555, username: 'owner_name', firstName: 'Иван' };
const STRANGER = { id: 666, username: 'stranger', firstName: 'Чужой' };
const ORIGIN = { ip: '203.0.113.5', userAgent: 'Mozilla/5.0 Chrome/131.0' };

function account(overrides: Partial<Account>): Account {
  return {
    id: 4,
    tgUserId: 555n,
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

function tokenOf(link: string): string {
  return link.replace('https://t.me/service_bot?start=login_', '');
}

/** Запрос создан и ссылка открыта владельцем; возвращает номер запроса и секрет ожидания */
async function openedLogin(): Promise<{ requestId: string; waitSecret: string }> {
  const created = await createLoginRequest(ORIGIN);
  const opened = await openLoginLink(tokenOf(created.link), BigInt(OWNER.id));
  if (opened.status !== 'opened') throw new Error('link was not opened');
  return { requestId: opened.request.requestId, waitSecret: created.waitSecret };
}

describe('admin-login.service', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    vi.clearAllMocks();
    redis = createFakeRedis();
    redisRef.current = redis;
    vi.mocked(resolveLoginAccount).mockResolvedValue(account({}));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createLoginRequest', () => {
    it('should give a bot link with a 32 byte token and a separate wait secret', async () => {
      const created = await createLoginRequest(ORIGIN);

      expect(created.link).toMatch(/^https:\/\/t\.me\/service_bot\?start=login_[A-Za-z0-9_-]{43}$/);
      expect(created.waitSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(created.waitSecret).not.toBe(tokenOf(created.link));
      expect(created.expiresInSeconds).toBe(300);
    });

    it('should keep neither the token nor the wait secret in Redis, only for 5 minutes', async () => {
      const created = await createLoginRequest(ORIGIN);

      const dump = JSON.stringify([...redis.store.entries()]);
      expect(dump).not.toContain(tokenOf(created.link));
      expect(dump).not.toContain(created.waitSecret);
      for (const key of redis.store.keys()) {
        expect(await redis.ttl(key)).toBe(300);
      }
    });

    it('should not log the token or the wait secret', async () => {
      const created = await createLoginRequest(ORIGIN);

      const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
      expect(logged).not.toContain(tokenOf(created.link));
      expect(logged).not.toContain(created.waitSecret);
    });
  });

  describe('openLoginLink', () => {
    it('should open a fresh link and show where the request came from', async () => {
      const created = await createLoginRequest(ORIGIN);

      const result = await openLoginLink(tokenOf(created.link), 555n);

      expect(result.status).toBe('opened');
      if (result.status !== 'opened') return;
      expect(result.request.ip).toBe(ORIGIN.ip);
      expect(result.request.userAgent).toBe(ORIGIN.userAgent);
      expect(result.request.createdAt).toBeInstanceOf(Date);
      expect(result.request.requestId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    });

    it('should refuse a link older than 5 minutes', async () => {
      vi.useFakeTimers();
      const created = await createLoginRequest(ORIGIN);
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      expect(await openLoginLink(tokenOf(created.link), 555n)).toEqual({ status: 'expired' });
      expect(logger.info).toHaveBeenCalledWith(
        { tgUserId: '555' },
        'Admin login link expired or unknown'
      );
    });

    it('should refuse the second use of a link by the same person', async () => {
      const created = await createLoginRequest(ORIGIN);
      await openLoginLink(tokenOf(created.link), 555n);

      expect(await openLoginLink(tokenOf(created.link), 555n)).toEqual({ status: 'reused' });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ tgUserId: '555' }),
        'Admin login link used again'
      );
    });

    it('should refuse a link already opened by someone else', async () => {
      const created = await createLoginRequest(ORIGIN);
      await openLoginLink(tokenOf(created.link), 555n);

      expect(await openLoginLink(tokenOf(created.link), 666n)).toEqual({ status: 'reused' });
    });

    it('should treat garbage as an unknown link without asking Redis', async () => {
      const get = vi.spyOn(redis, 'get');

      expect(await openLoginLink('<script>', 555n)).toEqual({ status: 'expired' });
      expect(await openLoginLink('', 555n)).toEqual({ status: 'expired' });
      expect(get).not.toHaveBeenCalled();
    });

    it('should treat a well-formed but unknown token as expired', async () => {
      expect(await openLoginLink('b'.repeat(43), 555n)).toEqual({ status: 'expired' });
    });

    it('should fail instead of hanging when Redis does not answer', async () => {
      vi.useFakeTimers();
      vi.spyOn(redis, 'get').mockReturnValue(new Promise(() => undefined));

      const assertion = expect(openLoginLink('b'.repeat(43), 555n)).rejects.toThrow(
        'Admin login storage timed out'
      );
      await vi.advanceTimersByTimeAsync(3_000);

      await assertion;
    });
  });

  describe('decideLogin', () => {
    it('should confirm the login of the person who opened the link', async () => {
      const { requestId } = await openedLogin();

      const result = await decideLogin(requestId, OWNER, 'confirm');

      expect(result).toEqual({ status: 'confirmed', account: account({}) });
      expect(resolveLoginAccount).toHaveBeenCalledWith(OWNER);
    });

    it('should refuse the button pressed by someone else', async () => {
      const { requestId, waitSecret } = await openedLogin();

      expect(await decideLogin(requestId, STRANGER, 'confirm')).toEqual({ status: 'foreign' });
      expect(resolveLoginAccount).not.toHaveBeenCalled();
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'opened' });
    });

    it('should count only the first press', async () => {
      const { requestId } = await openedLogin();
      await decideLogin(requestId, OWNER, 'reject');

      expect(await decideLogin(requestId, OWNER, 'confirm')).toEqual({ status: 'decided' });
      expect(resolveLoginAccount).not.toHaveBeenCalled();
    });

    it('should reject the login on "not me" and warn', async () => {
      const { requestId } = await openedLogin();

      expect(await decideLogin(requestId, OWNER, 'reject')).toEqual({ status: 'rejected' });
      expect(logger.warn).toHaveBeenCalledWith(
        { requestId, tgUserId: '555' },
        'Admin login rejected: "not me"'
      );
    });

    it('should not let a blocked account in', async () => {
      vi.mocked(resolveLoginAccount).mockResolvedValue(account({ status: 'BLOCKED' }));
      const { requestId } = await openedLogin();

      expect(await decideLogin(requestId, OWNER, 'confirm')).toEqual({ status: 'blocked' });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 4 }),
        'Admin login refused: account blocked'
      );
    });

    it('should refuse a decision after the request expired', async () => {
      vi.useFakeTimers();
      const { requestId } = await openedLogin();
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      expect(await decideLogin(requestId, OWNER, 'confirm')).toEqual({ status: 'expired' });
    });

    it('should refuse a malformed request id', async () => {
      expect(await decideLogin('bad', OWNER, 'confirm')).toEqual({ status: 'expired' });
    });

    it('should report the failure to the page when the account lookup fails', async () => {
      const failure = new Error('Database is down');
      vi.mocked(resolveLoginAccount).mockRejectedValue(failure);
      const { requestId, waitSecret } = await openedLogin();

      await expect(decideLogin(requestId, OWNER, 'confirm')).rejects.toBe(failure);
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'failed' });
    });
  });

  describe('readLoginStatus', () => {
    it('should wait until the link is opened', async () => {
      const created = await createLoginRequest(ORIGIN);

      expect(await readLoginStatus(created.waitSecret)).toEqual({ status: 'waiting' });
      await openLoginLink(tokenOf(created.link), 555n);
      expect(await readLoginStatus(created.waitSecret)).toEqual({ status: 'opened' });
    });

    it('should hand out a confirmed login exactly once', async () => {
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'confirm');

      const confirmed = await readLoginStatus(waitSecret);

      expect(confirmed).toEqual({
        status: 'confirmed',
        accountId: 4,
        sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
      });
      if (confirmed.status !== 'confirmed') throw new Error('not confirmed');
      expect(await touchAdminSession(confirmed.sessionToken)).toBe(4);
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'expired' });
    });

    it('should keep a confirmed login when the session could not be written', async () => {
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'confirm');
      const failure = new Error('Connection is closed.');
      vi.spyOn(redis, 'set').mockRejectedValueOnce(failure);

      await expect(readLoginStatus(waitSecret)).rejects.toBe(failure);

      expect(await readLoginStatus(waitSecret)).toEqual(
        expect.objectContaining({ status: 'confirmed', accountId: 4 })
      );
    });

    it('should give a session to one of two simultaneous polls and drop the spare one', async () => {
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'confirm');

      const results = await Promise.all([readLoginStatus(waitSecret), readLoginStatus(waitSecret)]);

      expect(results.map((result) => result.status).sort()).toEqual(['confirmed', 'expired']);
      const sessions = [...redis.store.keys()].filter((key) => key.startsWith('admin:session:'));
      expect(sessions).toHaveLength(1);
    });

    it('should still hand out the session when the wait secret could not be deleted', async () => {
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'confirm');
      vi.spyOn(redis, 'del').mockRejectedValueOnce(new Error('Connection is closed.'));

      expect(await readLoginStatus(waitSecret)).toEqual(
        expect.objectContaining({ status: 'confirmed' })
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ requestId }),
        'Could not delete admin login wait secret'
      );
    });

    it('should tell the page about "not me" once and forget the wait secret', async () => {
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'reject');

      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'rejected' });
      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'expired' });
    });

    it('should tell the page the account is blocked', async () => {
      vi.mocked(resolveLoginAccount).mockResolvedValue(account({ status: 'BLOCKED' }));
      const { requestId, waitSecret } = await openedLogin();
      await decideLogin(requestId, OWNER, 'confirm');

      expect(await readLoginStatus(waitSecret)).toEqual({ status: 'blocked' });
    });

    it('should report an expired login after 5 minutes', async () => {
      vi.useFakeTimers();
      const created = await createLoginRequest(ORIGIN);
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      expect(await readLoginStatus(created.waitSecret)).toEqual({ status: 'expired' });
    });

    it('should treat garbage as expired', async () => {
      expect(await readLoginStatus('garbage')).toEqual({ status: 'expired' });
    });
  });
});
