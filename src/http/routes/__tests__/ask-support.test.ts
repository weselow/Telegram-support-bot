import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

// Mock dependencies before imports
vi.mock('../../../config/redis-client.js', () => ({
  getRedisClient: vi.fn(() => ({
    getdel: vi.fn(),
    setex: vi.fn().mockResolvedValue('OK'),
  })),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../../config/env.js', () => ({
  env: {
    BOT_USERNAME: 'test_bot',
  },
}));

vi.mock('../../middleware/bot-filter.js', () => ({
  botFilterHook: vi.fn().mockImplementation(async () => {}),
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkIpRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));

vi.mock('../../../services/geoip.service.js', () => ({
  getLocationByIp: vi.fn().mockResolvedValue({ city: null, fullResponse: null }),
}));

import { getRedirectData, askSupportRoute, type RedirectData } from '../ask-support.js';
import { getRedisClient } from '../../../config/redis-client.js';
import { logger } from '../../../utils/logger.js';
import { checkIpRateLimit } from '../../../services/rate-limit.service.js';
import { getLocationByIp } from '../../../services/geoip.service.js';
import { botFilterHook } from '../../middleware/bot-filter.js';

describe('ask-support', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getRedirectData', () => {
    const redirectData: RedirectData = {
      projectId: 1,
      ip: '8.8.8.8',
      sourceUrl: 'https://example.com',
      city: 'Москва',
      geoipResponse: null,
      createdAt: '2025-12-27T12:00:00.000Z',
    };

    /** Redis с одной записью короткой ссылки; getdel забирает её */
    function redisWith(stored: string | null) {
      const mockRedis = {
        get: vi.fn().mockResolvedValue(stored),
        getdel: vi.fn().mockResolvedValue(stored),
        setex: vi.fn(),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      return mockRedis;
    }

    it('should return data and delete it from Redis in the bot of its project', async () => {
      const mockRedis = redisWith(JSON.stringify(redirectData));

      const result = await getRedirectData('abc12345', 1);

      expect(result).toEqual({ status: 'found', data: redirectData });
      expect(mockRedis.getdel).toHaveBeenCalledWith('redirect:abc12345');
    });

    it('should refuse the link of project 1 in the bot of project 2 and keep it', async () => {
      const mockRedis = redisWith(JSON.stringify(redirectData));

      const result = await getRedirectData('abc12345', 2);

      expect(result).toEqual({ status: 'otherProject' });
      expect(mockRedis.getdel).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { shortId: 'abc12345', botProjectId: 2, linkProjectId: 1 },
        'Support link opened in a bot of another project',
      );
    });

    it('should accept an old link without a project in any bot', async () => {
      const { projectId: _projectId, ...oldLink } = redirectData;
      redisWith(JSON.stringify(oldLink));

      const result = await getRedirectData('abc12345', 2);

      expect(result).toEqual({ status: 'found', data: oldLink });
    });

    it('should report not found when data not found', async () => {
      redisWith(null);

      expect(await getRedirectData('nonexistent', 1)).toEqual({ status: 'notFound' });
    });

    it('should report not found when another bot claimed the link first', async () => {
      const mockRedis = redisWith(JSON.stringify(redirectData));
      mockRedis.getdel.mockResolvedValue(null);

      expect(await getRedirectData('abc12345', 1)).toEqual({ status: 'notFound' });
    });

    it('should report not found and log error on Redis failure', async () => {
      const mockRedis = redisWith(null);
      mockRedis.get.mockRejectedValue(new Error('Redis error'));

      const result = await getRedirectData('abc12345', 1);

      expect(result).toEqual({ status: 'notFound' });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ shortId: 'abc12345' }),
        'Failed to get redirect data',
      );
    });

    it('should report not found on invalid JSON', async () => {
      redisWith('not valid json');

      const result = await getRedirectData('abc12345', 1);

      expect(result).toEqual({ status: 'notFound' });
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('GET /ask-support route', () => {
    let fastify: FastifyInstance;

    beforeEach(async () => {
      fastify = Fastify();
      askSupportRoute(fastify);
      await fastify.ready();
    });

    afterEach(async () => {
      await fastify.close();
    });

    it('should redirect to Telegram deep link on valid request', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      const response = await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        },
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toMatch(/^https:\/\/t\.me\/test_bot\?start=[0-9a-f]{8}$/);
      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.any(String),
        3600,
        expect.stringContaining('"projectId":1'),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ shortId: expect.any(String) }),
        'Created redirect entry',
      );
    });

    it('should return 429 when rate limited', async () => {
      vi.mocked(checkIpRateLimit).mockResolvedValue({
        allowed: false,
        remaining: 0,
        resetInSeconds: 30,
      });

      const response = await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0',
        },
      });

      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBe('30');
      expect(JSON.parse(response.body)).toEqual({
        error: 'Too Many Requests',
        retryAfter: 30,
      });
    });

    it('should include referer in redirect data', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0',
          referer: 'https://example.com/page',
        },
      });

      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.stringMatching(/^redirect:[0-9a-f]{8}$/),
        3600,
        expect.stringContaining('"sourceUrl":"https://example.com/page"'),
      );
    });

    it('should include city from GeoIP in redirect data', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });
      vi.mocked(getLocationByIp).mockResolvedValue({
        city: 'Москва',
        fullResponse: null,
      });

      await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0',
        },
      });

      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.any(String),
        3600,
        expect.stringContaining('"city":"Москва"'),
      );
    });

    it('should continue redirect even if Redis fails', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockRejectedValue(new Error('Redis error')),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      const response = await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0',
        },
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toMatch(/^https:\/\/t\.me\/test_bot\?start=/);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ shortId: expect.any(String) }),
        'Failed to save redirect data',
      );
    });

    it('should store the exact page from the pageUrl parameter', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      await fastify.inject({
        method: 'GET',
        url: `/ask-support?pageUrl=${encodeURIComponent('https://example.com/catalog/item-42?utm=ya')}`,
        headers: {
          'user-agent': 'Mozilla/5.0',
          // Браузер укорачивает Referer до домена при переходе на чужой сайт —
          // ровно из-за этого адрес страницы и приходится передавать отдельно
          referer: 'https://example.com/',
        },
      });

      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.any(String),
        3600,
        expect.stringContaining('"sourceUrl":"https://example.com/catalog/item-42?utm=ya"'),
      );
    });

    it('should ignore a pageUrl pointing at another site', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      await fastify.inject({
        method: 'GET',
        url: `/ask-support?pageUrl=${encodeURIComponent('https://evil.test/looks-like-a-bank')}`,
        headers: {
          'user-agent': 'Mozilla/5.0',
          referer: 'https://example.com/',
        },
      });

      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.any(String),
        3600,
        expect.stringContaining('"sourceUrl":"https://example.com/"'),
      );
    });

    it('should ignore a pageUrl when the request carries no referer', async () => {
      const mockRedis = {
        getdel: vi.fn(),
        setex: vi.fn().mockResolvedValue('OK'),
      };
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      await fastify.inject({
        method: 'GET',
        url: `/ask-support?pageUrl=${encodeURIComponent('https://evil.test/looks-like-a-bank')}`,
        headers: { 'user-agent': 'Mozilla/5.0' },
      });

      expect(mockRedis.setex).toHaveBeenCalledWith(
        expect.any(String),
        3600,
        expect.stringContaining('"sourceUrl":null'),
      );
    });

    it('should call botFilterHook', async () => {
      vi.mocked(checkIpRateLimit).mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 });

      await fastify.inject({
        method: 'GET',
        url: '/ask-support',
        headers: {
          'user-agent': 'Mozilla/5.0',
        },
      });

      expect(botFilterHook).toHaveBeenCalled();
    });
  });
});
