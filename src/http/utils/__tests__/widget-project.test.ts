import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import { checkKeyRateLimit } from '../../../services/rate-limit.service.js';
import { recordForeignWidgetHost } from '../../../services/widget-presence.service.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

vi.mock('../../../services/widget-presence.service.js', () => ({
  recordForeignWidgetHost: vi.fn(),
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 0, resetInSeconds: 60 }),
}));

vi.mock('../../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.supportapp.test',
    NODE_ENV: 'production',
  },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), findByPublicKey: vi.fn() },
}));

vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn() },
}));

import {
  clearWidgetProjectCache,
  forgetWidgetProject,
  isSessionOfOtherProject,
  openPublicWidgetRequest,
  openWidgetRequest,
  resolveWidgetProject,
} from '../widget-project.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import { logger } from '../../../utils/logger.js';
import { captureError } from '../../../config/sentry.js';

const KEY_A = 'pk_' + 'a'.repeat(32);
const KEY_B = 'pk_' + 'b'.repeat(32);

const PROJECTS = {
  1: { id: 1, publicKey: 'pk_' + '1'.repeat(32), allowAnyOrigin: true },
  2: { id: 2, publicKey: KEY_A, allowAnyOrigin: false },
  3: { id: 3, publicKey: KEY_B, allowAnyOrigin: false },
} as const;

const DOMAINS: Record<number, string[]> = { 1: [], 2: ['shop-a.test'], 3: ['shop-b.test'] };

function requestWith(query: Record<string, unknown> | undefined) {
  return { query, url: '/api/chat/init' } as never;
}

describe('widget-project', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWidgetProjectCache();
    vi.mocked(projectRepository.findById).mockImplementation(
      async (id) => (PROJECTS[id as keyof typeof PROJECTS] ?? null) as never
    );
    vi.mocked(projectRepository.findByPublicKey).mockImplementation(
      async (key) =>
        (Object.values(PROJECTS).find((project) => project.publicKey === key) ?? null) as never
    );
    vi.mocked(projectDomainRepository.findByProjectId).mockImplementation(
      async (projectId) => (DOMAINS[projectId] ?? []).map((domain) => ({ domain })) as never
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('resolveWidgetProject', () => {
    it('should take project 1 when the request has no key', async () => {
      const project = await resolveWidgetProject(requestWith({}));

      expect(project).toEqual({ id: 1, allowAnyOrigin: true, domains: [] });
      expect(projectRepository.findById).toHaveBeenCalledWith(1);
      expect(projectRepository.findByPublicKey).not.toHaveBeenCalled();
    });

    it('should take the project of the key with its domains', async () => {
      const project = await resolveWidgetProject(requestWith({ key: KEY_A }));

      expect(project).toEqual({ id: 2, allowAnyOrigin: false, domains: ['shop-a.test'] });
    });

    it('should return null for an unknown key and log it at debug level', async () => {
      const project = await resolveWidgetProject(requestWith({ key: 'pk_' + 'c'.repeat(32) }));

      expect(project).toBeNull();
      expect(logger.debug).toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty key', ''],
      ['a key of the wrong form', 'pk_123'],
      ['a key in upper case', 'pk_' + 'A'.repeat(32)],
      ['a repeated key', [KEY_A, KEY_B]],
    ])('should return null for %s without asking the database', async (_name, key) => {
      const project = await resolveWidgetProject(requestWith({ key }));

      expect(project).toBeNull();
      expect(projectRepository.findByPublicKey).not.toHaveBeenCalled();
    });

    it('should fail when project 1 is missing', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(null);

      await expect(resolveWidgetProject(requestWith({}))).rejects.toThrow(
        'Default project not found'
      );
    });

    it('should serve a known key from the cache for 30 seconds', async () => {
      vi.useFakeTimers();
      await resolveWidgetProject(requestWith({ key: KEY_A }));
      vi.advanceTimersByTime(29_000);
      await resolveWidgetProject(requestWith({ key: KEY_A }));

      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1_000);
      await resolveWidgetProject(requestWith({ key: KEY_A }));

      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(2);
    });

    it('should cache an unknown key for 10 seconds', async () => {
      vi.useFakeTimers();
      const unknown = 'pk_' + 'c'.repeat(32);
      await resolveWidgetProject(requestWith({ key: unknown }));
      vi.advanceTimersByTime(9_000);
      const cached = await resolveWidgetProject(requestWith({ key: unknown }));

      expect(cached).toBeNull();
      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1_000);
      await resolveWidgetProject(requestWith({ key: unknown }));

      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(2);
    });

    it('should keep unknown keys within the same 1000 entries', async () => {
      const keyOf = (n: number) => 'pk_' + n.toString(16).padStart(32, '0');
      await resolveWidgetProject(requestWith({ key: KEY_A }));
      for (let n = 0; n < 1000; n++) {
        await resolveWidgetProject(requestWith({ key: keyOf(n) }));
      }
      vi.mocked(projectRepository.findByPublicKey).mockClear();

      await resolveWidgetProject(requestWith({ key: keyOf(999) }));
      expect(projectRepository.findByPublicKey).not.toHaveBeenCalled();

      const project = await resolveWidgetProject(requestWith({ key: KEY_A }));
      expect(project?.id).toBe(2);
      expect(projectRepository.findByPublicKey).toHaveBeenCalledWith(KEY_A);
    });

    it('should evict the oldest entry beyond 1000 projects', async () => {
      vi.mocked(projectRepository.findByPublicKey).mockImplementation(
        async (key) => ({ id: 10, publicKey: key, allowAnyOrigin: false }) as never
      );
      const keyOf = (n: number) => 'pk_' + n.toString(16).padStart(32, '0');
      for (let n = 0; n <= 1000; n++) {
        await resolveWidgetProject(requestWith({ key: keyOf(n) }));
      }
      vi.mocked(projectRepository.findByPublicKey).mockClear();

      await resolveWidgetProject(requestWith({ key: keyOf(1000) }));
      await resolveWidgetProject(requestWith({ key: keyOf(1) }));
      expect(projectRepository.findByPublicKey).not.toHaveBeenCalled();

      await resolveWidgetProject(requestWith({ key: keyOf(0) }));
      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(1);
    });
  });

  describe('forgetWidgetProject', () => {
    it('should drop the cached project of the key at once and keep the other keys', async () => {
      await resolveWidgetProject(requestWith({ key: KEY_A }));
      await resolveWidgetProject(requestWith({ key: KEY_B }));
      vi.mocked(projectRepository.findByPublicKey).mockClear();
      vi.mocked(projectRepository.findByPublicKey).mockImplementation(async (key) =>
        key === KEY_A ? null : (PROJECTS[3] as never)
      );

      forgetWidgetProject(KEY_A, 3);

      expect(await resolveWidgetProject(requestWith({ key: KEY_A }))).toBeNull();
      expect((await resolveWidgetProject(requestWith({ key: KEY_B })))?.id).toBe(3);
      expect(projectRepository.findByPublicKey).toHaveBeenCalledTimes(1);
      expect(projectRepository.findByPublicKey).toHaveBeenCalledWith(KEY_A);
    });

    it('should log the project whose key is forgotten', () => {
      forgetWidgetProject(KEY_A, 3);

      expect(logger.info).toHaveBeenCalledWith(
        { projectId: 3, reason: 'project deleted' },
        'Widget project cache entry dropped'
      );
    });
  });

  describe('isSessionOfOtherProject', () => {
    it('should be true only for a session of another project', async () => {
      vi.mocked(userRepository.findByWebSessionId).mockResolvedValue({ projectId: 2 } as never);

      expect(await isSessionOfOtherProject('s', 3)).toBe(true);
      expect(await isSessionOfOtherProject('s', 2)).toBe(false);
    });

    it('should be false for an unknown session', async () => {
      vi.mocked(userRepository.findByWebSessionId).mockResolvedValue(null);

      expect(await isSessionOfOtherProject('s', 2)).toBe(false);
    });
  });

  describe('openWidgetRequest', () => {
    let fastify: FastifyInstance;

    beforeEach(async () => {
      fastify = Fastify();
      fastify.route({
        method: ['GET', 'OPTIONS'],
        url: '/probe',
        handler: async (request, reply) => {
          const project = await openWidgetRequest(request, reply, 'GET, OPTIONS');
          if (!project) {
            return reply;
          }
          return { projectId: project.id };
        },
      });
      await fastify.ready();
    });

    afterEach(async () => {
      await fastify.close();
    });

    it('should not open the chat with the key of project A on a domain of project B', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://shop-b.test' },
      });

      expect(response.statusCode).toBe(403);
      expect(recordProjectEvent).toHaveBeenCalledWith(2, {
        kind: 'WIDGET', code: 'WIDGET_FOREIGN_ORIGIN', severity: 'WARNING',
      });
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
      });
    });

    it('should open the chat on a subdomain of the project domain with the exact origin', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://www.shop-a.test' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ projectId: 2 });
      expect(response.headers['access-control-allow-origin']).toBe('https://www.shop-a.test');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(response.headers['access-control-allow-methods']).toBe('GET, OPTIONS');
      expect(response.headers.vary).toBe('Origin');
    });

    it('should accept the service domain for any project', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_B}`,
        headers: { origin: 'https://admin.supportapp.test' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ projectId: 3 });
    });

    it('should accept any site for project 1 without a key when it allows any origin', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/probe',
        headers: { origin: 'https://legacy-site.example' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ projectId: 1 });
      expect(response.headers['access-control-allow-origin']).toBe('https://legacy-site.example');
    });

    it('should reject a request without an origin', async () => {
      const response = await fastify.inject({ method: 'GET', url: '/probe' });

      expect(response.statusCode).toBe(403);
      expect(recordProjectEvent).not.toHaveBeenCalled();
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
      });
    });

    it('should remember the host of a foreign origin for the project', async () => {
      await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://Shop-B.test:8443' },
      });

      expect(recordForeignWidgetHost).toHaveBeenCalledWith(2, 'shop-b.test:8443');
    });

    it('should skip an origin that cannot be parsed', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'not a url' },
      });

      expect(response.statusCode).toBe(403);
      expect(recordForeignWidgetHost).not.toHaveBeenCalled();
    });

    it('should not remember the host when the rate limit is exceeded', async () => {
      vi.mocked(checkKeyRateLimit).mockResolvedValueOnce({ allowed: false, remaining: 0, resetInSeconds: 30 });

      await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://shop-b.test' },
      });

      expect(recordForeignWidgetHost).not.toHaveBeenCalled();
    });

    it('should not write the foreign origin event when the rate limit is exceeded', async () => {
      vi.mocked(checkKeyRateLimit).mockResolvedValueOnce({ allowed: false, remaining: 0, resetInSeconds: 30 });

      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://shop-b.test' },
      });

      expect(response.statusCode).toBe(403);
      expect(recordProjectEvent).not.toHaveBeenCalled();
    });

    it('should still refuse with 403 when recording the foreign origin fails', async () => {
      const failure = new Error('redis down');
      vi.mocked(checkKeyRateLimit).mockRejectedValueOnce(failure);

      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://shop-b.test' },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'CORS_ERROR' } });
      expect(captureError).toHaveBeenCalledWith(failure, {
        action: 'recordForeignOrigin',
        projectId: 2,
      });
    });

    it('should answer 404 WIDGET_KEY_UNKNOWN for an unknown key', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/probe?key=pk_bad',
        headers: { origin: 'https://shop-a.test' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'WIDGET_KEY_UNKNOWN', message: 'Unknown widget key' },
      });
    });

    it('should answer a preflight with an unknown key 204 with CORS headers', async () => {
      const response = await fastify.inject({
        method: 'OPTIONS',
        url: '/probe?key=pk_' + 'c'.repeat(32),
        headers: { origin: 'https://shop-a.test' },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('https://shop-a.test');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(response.headers['access-control-allow-methods']).toBe('GET, OPTIONS');
      expect(response.headers['access-control-allow-headers']).toBe('Content-Type');
      expect(response.headers.vary).toBe('Origin');
    });

    it('should answer a request with an unknown key 404 the widget can read', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/probe?key=pk_' + 'c'.repeat(32),
        headers: { origin: 'https://shop-a.test' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
      expect(response.headers['access-control-allow-origin']).toBe('https://shop-a.test');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(response.headers.vary).toBe('Origin');
    });

    it('should not echo an origin that is not http(s) for an unknown key', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/probe?key=pk_bad',
        headers: { origin: 'chrome-extension://abc' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('should answer 500 and report when the database fails', async () => {
      vi.mocked(projectRepository.findByPublicKey).mockRejectedValue(new Error('db down'));

      const response = await fastify.inject({
        method: 'GET',
        url: `/probe?key=${KEY_A}`,
        headers: { origin: 'https://shop-a.test' },
      });

      expect(response.statusCode).toBe(500);
      expect(logger.error).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'resolveWidgetProject',
      });
    });
  });

  describe('openPublicWidgetRequest', () => {
    let fastify: FastifyInstance;

    beforeEach(async () => {
      fastify = Fastify();
      fastify.get('/picture', async (request, reply) => {
        const project = await openPublicWidgetRequest(request, reply);
        if (!project) {
          return reply;
        }
        return { projectId: project.id };
      });
      await fastify.ready();
    });

    afterEach(async () => {
      await fastify.close();
    });

    it('should serve a request without an origin with no CORS headers', async () => {
      const response = await fastify.inject({ method: 'GET', url: `/picture?key=${KEY_B}` });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ projectId: 3 });
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('should serve any http(s) site with its own origin and without credentials', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/picture?key=${KEY_A}`,
        headers: { origin: 'https://other-site.example' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('https://other-site.example');
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
      expect(response.headers.vary).toBe('Origin');
    });

    it('should answer 404 WIDGET_KEY_UNKNOWN for an unknown key', async () => {
      const response = await fastify.inject({ method: 'GET', url: '/picture?key=pk_bad' });

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
    });

    it('should answer 500 when the database fails', async () => {
      vi.mocked(projectRepository.findByPublicKey).mockRejectedValue(new Error('db down'));

      const response = await fastify.inject({ method: 'GET', url: `/picture?key=${KEY_A}` });

      expect(response.statusCode).toBe(500);
    });
  });
});
