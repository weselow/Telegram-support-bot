import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createFakeRedis, type FakeRedis } from './fake-redis.js';

const { redisRef } = vi.hoisted(() => ({ redisRef: { current: null as unknown } }));

vi.mock('../../config/redis-client.js', () => ({
  getRedisClient: () => redisRef.current,
}));

import {
  ADMIN_SESSION_TTL_SECONDS,
  createAdminSession,
  deleteAdminSession,
  touchAdminSession,
} from '../admin-session.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('admin-session.service', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    redis = createFakeRedis();
    redisRef.current = redis;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('createAdminSession', () => {
    it('should store only the hash of a random 32 byte token for 30 days', async () => {
      const token = await createAdminSession(7);

      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const keys = [...redis.store.keys()];
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^admin:session:[0-9a-f]{64}$/);
      expect(keys[0]).not.toContain(token);
      expect(await redis.ttl(keys[0] ?? '')).toBe(ADMIN_SESSION_TTL_SECONDS);
    });

    it('should give a different token every time', async () => {
      const first = await createAdminSession(7);
      const second = await createAdminSession(7);

      expect(first).not.toBe(second);
    });
  });

  describe('touchAdminSession', () => {
    it('should return the account of a live session', async () => {
      const token = await createAdminSession(7);

      expect(await touchAdminSession(token)).toBe(7);
    });

    it('should slide the expiry forward on every use', async () => {
      vi.useFakeTimers();
      const token = await createAdminSession(7);
      vi.advanceTimersByTime(29 * DAY_MS);

      expect(await touchAdminSession(token)).toBe(7);
      vi.advanceTimersByTime(29 * DAY_MS);

      expect(await touchAdminSession(token)).toBe(7);
    });

    it('should forget a session unused for 30 days', async () => {
      vi.useFakeTimers();
      const token = await createAdminSession(7);
      vi.advanceTimersByTime(30 * DAY_MS + 1000);

      expect(await touchAdminSession(token)).toBeNull();
    });

    it('should reject a malformed token without asking Redis', async () => {
      const getex = vi.spyOn(redis, 'getex');

      expect(await touchAdminSession('garbage')).toBeNull();
      expect(getex).not.toHaveBeenCalled();
    });

    it('should fail instead of hanging when Redis does not answer', async () => {
      vi.useFakeTimers();
      vi.spyOn(redis, 'getex').mockReturnValue(new Promise(() => undefined));
      const token = 'a'.repeat(43);

      const pending = touchAdminSession(token);
      const assertion = expect(pending).rejects.toThrow('Admin session read timed out');
      await vi.advanceTimersByTimeAsync(3_000);

      await assertion;
    });
  });

  describe('deleteAdminSession', () => {
    it('should end the session', async () => {
      const token = await createAdminSession(7);

      await deleteAdminSession(token);

      expect(await touchAdminSession(token)).toBeNull();
    });

    it('should ignore a malformed token', async () => {
      const del = vi.spyOn(redis, 'del');

      await deleteAdminSession('garbage');

      expect(del).not.toHaveBeenCalled();
    });
  });
});
