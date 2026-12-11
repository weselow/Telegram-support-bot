import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

// Mock dependencies
vi.mock('../../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.clientsite.test',
    NODE_ENV: 'production',
  },
}));

vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    findById: vi.fn().mockResolvedValue({ id: 1, allowAnyOrigin: false }),
    findByPublicKey: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn().mockResolvedValue(null) },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureMessage: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 19, resetInSeconds: 60 }),
}));

// Отказ по чужому Origin запоминает адрес (Redis) и пишет событие журнала (база)
vi.mock('../../../services/widget-presence.service.js', () => ({
  recordForeignWidgetHost: vi.fn(),
}));

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

// Юнит-тест не ходит в настоящий Redis: клиент подменён пустой заглушкой
vi.mock('../../../config/redis-client.js', () => ({ getRedisClient: vi.fn() }));

import { widgetErrorsRoutes } from '../widget-errors.js';
import { captureMessage } from '../../../config/sentry.js';
import { checkKeyRateLimit } from '../../../services/rate-limit.service.js';
import { getRedisClient } from '../../../config/redis-client.js';

const mockCaptureMessage = vi.mocked(captureMessage);
const mockCheckKeyRateLimit = vi.mocked(checkKeyRateLimit);

describe('Widget Errors Route', () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    mockCaptureMessage.mockClear();
    mockCheckKeyRateLimit.mockClear();
    mockCheckKeyRateLimit.mockResolvedValue({ allowed: true, remaining: 19, resetInSeconds: 60 });
    fastify = Fastify();
    widgetErrorsRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  describe('OPTIONS /api/widget/errors', () => {
    it('should allow preflight from valid origin', async () => {
      const response = await fastify.inject({
        method: 'OPTIONS',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('https://clientsite.test');
      expect(response.headers['access-control-allow-methods']).toBe('POST, OPTIONS');
    });

    it('should reject preflight from invalid origin', async () => {
      const response = await fastify.inject({
        method: 'OPTIONS',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://evil.com',
        },
      });

      expect(response.statusCode).toBe(403);
      expect(JSON.parse(response.body)).toEqual({
        success: false,
        error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
      });
    });

    it('should refuse a foreign origin without going to Redis', async () => {
      const response = await fastify.inject({
        method: 'OPTIONS',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://evil.com',
        },
      });

      expect(response.statusCode).toBe(403);
      expect(getRedisClient).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/widget/errors', () => {
    it('should accept valid error batch', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: {
                userAgent: 'TestBrowser/1.0',
                url: 'https://clientsite.test/shop',
                timestamp: '2025-12-30T12:00:00Z',
              },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        success: true,
        data: { processed: 1 },
      });

      expect(mockCaptureMessage).toHaveBeenCalledWith(
        'Test error',
        'error',
        expect.objectContaining({
          userAgent: 'TestBrowser/1.0',
          pageUrl: 'https://clientsite.test/shop',
        }),
        { source: 'widget' }
      );
    });

    it('should accept warning level', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'warn',
              message: 'Test warning',
              context: {
                userAgent: 'TestBrowser/1.0',
                url: 'https://clientsite.test/shop',
                timestamp: '2025-12-30T12:00:00Z',
              },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockCaptureMessage).toHaveBeenCalledWith(
        'Test warning',
        'warning',
        expect.any(Object),
        { source: 'widget' }
      );
    });

    it('should include sessionId in context', async () => {
      await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: {
                sessionId: 'test-session-123',
                userAgent: 'TestBrowser/1.0',
                url: 'https://clientsite.test/shop',
                timestamp: '2025-12-30T12:00:00Z',
              },
            },
          ],
        },
      });

      expect(mockCaptureMessage).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          sessionId: 'test-session-123',
        }),
        expect.any(Object)
      );
    });

    it('should include stack trace in context', async () => {
      await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: {
                userAgent: 'TestBrowser/1.0',
                url: 'https://clientsite.test/shop',
                timestamp: '2025-12-30T12:00:00Z',
              },
              stack: 'Error: Test error\n    at test.js:1:1',
            },
          ],
        },
      });

      expect(mockCaptureMessage).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({
          stack: 'Error: Test error\n    at test.js:1:1',
        }),
        expect.any(Object)
      );
    });

    it('should process multiple errors in batch', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Error 1',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
            {
              level: 'warn',
              message: 'Warning 2',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        success: true,
        data: { processed: 2 },
      });
      expect(mockCaptureMessage).toHaveBeenCalledTimes(2);
    });

    it('should reject request without errors array', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          message: 'invalid format',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body)).toEqual({
        success: false,
        error: { code: 'INVALID_BODY', message: 'errors array is required' },
      });
    });

    it('should skip invalid errors in batch', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            { level: 'invalid', message: 'Bad level' }, // Invalid level
            {
              level: 'error',
              message: 'Valid error',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
            { message: 'No context' }, // Missing context
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        success: true,
        data: { processed: 1 },
      });
    });

    it('should limit batch size to 10', async () => {
      const errors = Array.from({ length: 15 }, (_, i) => ({
        level: 'error' as const,
        message: `Error ${i}`,
        context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
      }));

      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: { errors },
      });

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        success: true,
        data: { processed: 10 },
      });
    });

    it('should truncate long messages', async () => {
      const longMessage = 'A'.repeat(2000);

      await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: longMessage,
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(mockCaptureMessage).toHaveBeenCalledWith(
        expect.stringMatching(/^A{1000}$/),
        expect.any(String),
        expect.any(Object),
        expect.any(Object)
      );
    });

    it('should sanitize control characters in messages', async () => {
      const maliciousMessage = 'Error\r\n\x00Injected\x1FLine';

      await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: maliciousMessage,
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(mockCaptureMessage).toHaveBeenCalledWith(
        'Error   Injected Line',
        expect.any(String),
        expect.any(Object),
        expect.any(Object)
      );
    });

    it('should reject request from invalid origin', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://malicious.com',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(403);
      expect(mockCaptureMessage).not.toHaveBeenCalled();
    });
  });

  describe('Rate Limiting', () => {
    it('should include rate limit headers in response', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['x-ratelimit-limit']).toBe('20');
      expect(response.headers['x-ratelimit-remaining']).toBe('19');
      expect(response.headers['x-ratelimit-reset']).toBe('60');
    });

    it('should use origin as rate limit key', async () => {
      await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(mockCheckKeyRateLimit).toHaveBeenCalledWith(
        'widget-errors:https://clientsite.test',
        { maxRequests: 20, windowSeconds: 60 }
      );
    });

    it('should return 429 when rate limit exceeded', async () => {
      mockCheckKeyRateLimit.mockResolvedValue({ allowed: false, remaining: 0, resetInSeconds: 45 });

      const response = await fastify.inject({
        method: 'POST',
        url: '/api/widget/errors',
        headers: {
          origin: 'https://clientsite.test',
          'content-type': 'application/json',
        },
        payload: {
          errors: [
            {
              level: 'error',
              message: 'Test error',
              context: { userAgent: 'Test', url: 'https://x.ru', timestamp: '2025-12-30T12:00:00Z' },
            },
          ],
        },
      });

      expect(response.statusCode).toBe(429);
      expect(JSON.parse(response.body)).toEqual({
        success: false,
        error: { code: 'RATE_LIMIT', message: 'Too many requests' },
      });
      expect(response.headers['x-ratelimit-remaining']).toBe('0');
      expect(response.headers['x-ratelimit-reset']).toBe('45');
      expect(mockCaptureMessage).not.toHaveBeenCalled();
    });
  });
});
