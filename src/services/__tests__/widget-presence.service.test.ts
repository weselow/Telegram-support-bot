import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFakeRedis, type FakeRedis } from './fake-redis.js';

vi.mock('../../config/redis-client.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

import {
  getForeignWidgetHost,
  getWidgetPresence,
  recordForeignWidgetHost,
  recordWidgetPresence,
} from '../widget-presence.service.js';
import { getRedisClient } from '../../config/redis-client.js';
import { logger } from '../../utils/logger.js';
import { captureError } from '../../config/sentry.js';

const THIRTY_DAYS = 30 * 24 * 60 * 60;

describe('widget-presence.service', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    redis = createFakeRedis();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('recordWidgetPresence', () => {
    it('should store the time and host for 30 days under widget:seen:<projectId>', async () => {
      const recorded = await recordWidgetPresence(7, 'shop.example');

      expect(recorded).toBe(true);
      expect(JSON.parse((await redis.get('widget:seen:7')) ?? 'null')).toEqual({
        at: '2026-12-10T12:00:00.000Z',
        host: 'shop.example',
      });
      expect(await redis.ttl('widget:seen:7')).toBe(THIRTY_DAYS);
    });

    it('should not write the project more than once a minute', async () => {
      await recordWidgetPresence(7, 'shop.example');
      vi.advanceTimersByTime(30 * 1000);

      const recorded = await recordWidgetPresence(7, 'other.example');

      expect(recorded).toBe(false);
      expect(JSON.parse((await redis.get('widget:seen:7')) ?? 'null')).toEqual({
        at: '2026-12-10T12:00:00.000Z',
        host: 'shop.example',
      });
    });

    it('should write again once the minute is over', async () => {
      await recordWidgetPresence(7, 'shop.example');
      vi.advanceTimersByTime(61 * 1000);

      const recorded = await recordWidgetPresence(7, 'other.example');

      expect(recorded).toBe(true);
      expect(JSON.parse((await redis.get('widget:seen:7')) ?? 'null')).toEqual({
        at: '2026-12-10T12:01:01.000Z',
        host: 'other.example',
      });
    });

    it('should limit each project separately', async () => {
      await recordWidgetPresence(7, 'shop.example');

      const recorded = await recordWidgetPresence(8, 'other.example');

      expect(recorded).toBe(true);
      expect(await redis.get('widget:seen:8')).not.toBeNull();
    });

    it('should report a Redis failure and not throw', async () => {
      const failure = new Error('Redis down');
      vi.mocked(getRedisClient).mockReturnValue({
        set: vi.fn().mockRejectedValue(failure),
      } as never);

      const recorded = await recordWidgetPresence(7, 'shop.example');

      expect(recorded).toBe(false);
      expect(logger.error).toHaveBeenCalledWith(
        { error: failure, projectId: 7 },
        'Failed to record widget presence'
      );
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'recordWidgetPresence',
        projectId: 7,
      });
    });
  });

  describe('recordForeignWidgetHost', () => {
    it('should store the time and host for 30 days under widget:foreign:<projectId>', async () => {
      await recordForeignWidgetHost(7, 'other.example');

      expect(JSON.parse((await redis.get('widget:foreign:7')) ?? 'null')).toEqual({
        at: '2026-12-10T12:00:00.000Z',
        host: 'other.example',
      });
      expect(await redis.ttl('widget:foreign:7')).toBe(THIRTY_DAYS);
      expect(await redis.get('widget:seen:7')).toBeNull();
    });

    it('should keep the latest host', async () => {
      await recordForeignWidgetHost(7, 'one.example');
      vi.advanceTimersByTime(61 * 1000);
      await recordForeignWidgetHost(7, 'two.example');

      expect(await getForeignWidgetHost(7)).toEqual({
        at: '2026-12-10T12:01:01.000Z',
        host: 'two.example',
      });
    });

    it('should report a Redis failure and not throw', async () => {
      const failure = new Error('Redis down');
      vi.mocked(getRedisClient).mockReturnValue({
        set: vi.fn().mockRejectedValue(failure),
      } as never);

      await expect(recordForeignWidgetHost(7, 'other.example')).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(
        { error: failure, projectId: 7 },
        'Failed to record foreign widget host'
      );
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'recordForeignWidgetHost',
        projectId: 7,
      });
    });
  });

  describe('getForeignWidgetHost', () => {
    it('should return null when no foreign site was seen', async () => {
      expect(await getForeignWidgetHost(7)).toBeNull();
    });
  });

  describe('getWidgetPresence', () => {
    it('should return the last record of the project', async () => {
      await recordWidgetPresence(7, 'shop.example');

      expect(await getWidgetPresence(7)).toEqual({
        at: '2026-12-10T12:00:00.000Z',
        host: 'shop.example',
      });
    });

    it('should return null when the widget was not seen', async () => {
      expect(await getWidgetPresence(7)).toBeNull();
    });
  });
});
