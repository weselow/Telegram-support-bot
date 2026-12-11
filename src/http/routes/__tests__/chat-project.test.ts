import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

vi.mock('../../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.supportapp.test',
    NODE_ENV: 'production',
  },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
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

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 0, resetInSeconds: 60 }),
  checkIpRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 }),
}));

vi.mock('../../../services/geoip.service.js', () => ({
  getLocationByIp: vi.fn().mockResolvedValue({ city: null, fullResponse: null }),
}));

vi.mock('../../../services/web-chat.service.js', () => ({
  initSession: vi.fn(),
  getHistory: vi.fn(),
  getStatus: vi.fn(),
  sendMessage: vi.fn(),
  sendFile: vi.fn(),
  linkTelegram: vi.fn(),
  closeTicket: vi.fn(),
}));

vi.mock('../../../services/bot-info.service.js', () => ({
  getBotInfo: vi.fn(),
  getBotAvatar: vi.fn(),
}));

import { chatRoutes } from '../chat.js';
import { clearWidgetProjectCache } from '../../utils/widget-project.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import {
  closeTicket,
  getHistory,
  getStatus,
  initSession,
  linkTelegram,
  sendMessage,
} from '../../../services/web-chat.service.js';
import { getBotAvatar, getBotInfo } from '../../../services/bot-info.service.js';
import { SESSION_OF_OTHER_PROJECT } from '../../../constants/errors.js';

const KEY_A = 'pk_' + 'a'.repeat(32);
const KEY_B = 'pk_' + 'b'.repeat(32);
const SESSION = '550e8400-e29b-41d4-a716-446655440000';
/** Cookie проекта A (№2) и та же сессия под именем cookie проекта B (№3) */
const COOKIE_A = `webchat_session_p2=${SESSION}`;
const COOKIE_AS_B = `webchat_session_p3=${SESSION}`;

/** Проект №1 (старая строка вставки) и два проекта со своими доменами */
const PROJECTS = [
  { id: 1, publicKey: 'pk_' + '1'.repeat(32), allowAnyOrigin: false, domains: ['legacy.test'] },
  { id: 2, publicKey: KEY_A, allowAnyOrigin: false, domains: ['shop-a.test'] },
  { id: 3, publicKey: KEY_B, allowAnyOrigin: false, domains: ['shop-b.test'] },
];

describe('chat (project of the widget key)', () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    clearWidgetProjectCache();
    vi.mocked(projectRepository.findById).mockImplementation(
      async (id) => (PROJECTS.find((project) => project.id === id) ?? null) as never
    );
    vi.mocked(projectRepository.findByPublicKey).mockImplementation(
      async (key) => (PROJECTS.find((project) => project.publicKey === key) ?? null) as never
    );
    vi.mocked(projectDomainRepository.findByProjectId).mockImplementation(
      async (projectId) =>
        (PROJECTS.find((project) => project.id === projectId)?.domains ?? []).map((domain) => ({
          domain,
        })) as never
    );
    vi.mocked(userRepository.findByWebSessionId).mockResolvedValue(null);
    vi.mocked(initSession).mockResolvedValue({
      sessionId: SESSION,
      isNewSession: true,
      hasHistory: false,
      telegramLinked: false,
      status: 'NEW',
    });

    fastify = Fastify();
    await chatRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  function init(url: string, origin: string, cookie?: string) {
    return fastify.inject({
      method: 'POST',
      url,
      headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      payload: {},
    });
  }

  describe('origin of the key project', () => {
    it('should not open the chat with the key of project A on a domain of project B', async () => {
      const preflight = await fastify.inject({
        method: 'OPTIONS',
        url: `/api/chat/init?key=${KEY_A}`,
        headers: { origin: 'https://shop-b.test' },
      });
      const response = await init(`/api/chat/init?key=${KEY_A}`, 'https://shop-b.test');

      expect(preflight.statusCode).toBe(403);
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('CORS_ERROR');
      expect(initSession).not.toHaveBeenCalled();
    });

    it('should open the chat on a domain of the key project and create the visitor there', async () => {
      const response = await init(`/api/chat/init?key=${KEY_A}`, 'https://www.shop-a.test');

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('https://www.shop-a.test');
      expect(initSession).toHaveBeenCalledWith(expect.any(String), 2, expect.any(Object));
    });

    it('should keep the old embed code without a key working as project 1', async () => {
      const response = await init('/api/chat/init', 'https://legacy.test');
      const foreign = await init('/api/chat/init', 'https://shop-a.test');

      expect(response.statusCode).toBe(200);
      expect(initSession).toHaveBeenCalledWith(expect.any(String), 1, expect.any(Object));
      expect(foreign.statusCode).toBe(403);
    });

    it('should accept any site for project 1 without a key when it allows any origin', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({
        id: 1,
        allowAnyOrigin: true,
      } as never);

      const response = await init('/api/chat/init', 'https://any-shop.example');

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('https://any-shop.example');
    });

    it('should accept the service domain with the key of any project', async () => {
      const response = await init(`/api/chat/init?key=${KEY_B}`, 'https://admin.supportapp.test');

      expect(response.statusCode).toBe(200);
      expect(initSession).toHaveBeenCalledWith(expect.any(String), 3, expect.any(Object));
    });

    it('should answer 404 WIDGET_KEY_UNKNOWN for an unknown key', async () => {
      const response = await init('/api/chat/init?key=pk_' + 'c'.repeat(32), 'https://shop-a.test');

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
    });

    it('should take the bot info of the key project with the key for its avatar', async () => {
      vi.mocked(getBotInfo).mockResolvedValue({ name: 'B', username: 'b_bot', avatarUrl: '' });

      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/bot-info?key=${KEY_B}`,
        headers: { origin: 'https://shop-b.test' },
      });

      expect(response.statusCode).toBe(200);
      expect(getBotInfo).toHaveBeenCalledWith(3, KEY_B);
    });

    it('should take the bot info of project 1 without a key', async () => {
      vi.mocked(getBotInfo).mockResolvedValue({ name: 'A', username: 'a_bot', avatarUrl: '' });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/chat/bot-info',
        headers: { origin: 'https://legacy.test' },
      });

      expect(response.statusCode).toBe(200);
      expect(getBotInfo).toHaveBeenCalledWith(1, undefined);
    });
  });

  describe('bot avatar', () => {
    beforeEach(() => {
      vi.mocked(getBotAvatar).mockResolvedValue({
        data: Buffer.from('<svg/>'),
        contentType: 'image/svg+xml',
      });
    });

    it('should serve the avatar of the key project to a page without an origin', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/bot-avatar?key=${KEY_B}`,
      });

      expect(response.statusCode).toBe(200);
      expect(getBotAvatar).toHaveBeenCalledWith(3);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('should serve the avatar to any site with its origin and Vary', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/bot-avatar?key=${KEY_B}`,
        headers: { origin: 'https://not-a-project-domain.example' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(
        'https://not-a-project-domain.example'
      );
      expect(response.headers.vary).toBe('Origin');
      expect(response.headers['cache-control']).toBe('public, max-age=3600');
    });

    it('should answer 404 for an unknown key', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/api/chat/bot-avatar?key=pk_' + 'c'.repeat(32),
      });

      expect(response.statusCode).toBe(404);
      expect(getBotAvatar).not.toHaveBeenCalled();
    });
  });

  describe('unknown key', () => {
    it('should let the widget read 404 WIDGET_KEY_UNKNOWN after a 204 preflight', async () => {
      const url = '/api/chat/init?key=pk_' + 'c'.repeat(32);
      const preflight = await fastify.inject({
        method: 'OPTIONS',
        url,
        headers: { origin: 'https://shop-a.test' },
      });
      const response = await init(url, 'https://shop-a.test');

      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('https://shop-a.test');
      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
      expect(response.headers['access-control-allow-origin']).toBe('https://shop-a.test');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(initSession).not.toHaveBeenCalled();
    });
  });

  describe('session cookie of each project', () => {
    it('should give two projects on one site two independent sessions', async () => {
      const first = await init(`/api/chat/init?key=${KEY_A}`, 'https://admin.supportapp.test');
      const cookieA = String(first.headers['set-cookie']).split(';')[0] ?? '';
      vi.mocked(userRepository.findByWebSessionId).mockResolvedValue({ projectId: 2 } as never);

      const second = await init(
        `/api/chat/init?key=${KEY_B}`,
        'https://admin.supportapp.test',
        cookieA
      );

      expect(cookieA).toMatch(/^webchat_session_p2=[0-9a-f-]{36}$/);
      expect(second.statusCode).toBe(200);
      expect(String(second.headers['set-cookie'])).toMatch(/^webchat_session_p3=/);
      const [[sessionA], [sessionB]] = vi.mocked(initSession).mock.calls;
      expect(sessionA).not.toBe(sessionB);
      expect(vi.mocked(initSession).mock.calls[1]?.[1]).toBe(3);
    });

    it('should keep the session of an old visitor of project 1', async () => {
      const response = await init('/api/chat/init', 'https://legacy.test', `webchat_session=${SESSION}`);

      expect(response.statusCode).toBe(200);
      expect(initSession).toHaveBeenCalledWith(SESSION, 1, expect.any(Object));
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('should set the old cookie name for project 1 with its key', async () => {
      const response = await init(`/api/chat/init?key=${PROJECTS[0]?.publicKey ?? ''}`, 'https://legacy.test');

      expect(String(response.headers['set-cookie'])).toMatch(/^webchat_session=/);
    });

    it('should not read the cookie of project 1 for another project', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/history?key=${KEY_A}`,
        headers: { origin: 'https://shop-a.test', cookie: `webchat_session=${SESSION}` },
      });

      expect(response.statusCode).toBe(401);
      expect(getHistory).not.toHaveBeenCalled();
    });
  });

  describe('session of another project', () => {
    beforeEach(() => {
      vi.mocked(userRepository.findByWebSessionId).mockResolvedValue({ projectId: 2 } as never);
    });

    it('should refuse init with 403 when the service finds the session in another project', async () => {
      vi.mocked(initSession).mockRejectedValue(new Error(SESSION_OF_OTHER_PROJECT));

      const response = await init(`/api/chat/init?key=${KEY_B}`, 'https://shop-b.test', COOKIE_AS_B);

      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('SESSION_PROJECT_MISMATCH');
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it.each([
      ['GET', '/api/chat/history', undefined, getHistory],
      ['GET', '/api/chat/status', undefined, getStatus],
      ['POST', '/api/chat/message', { text: 'hi' }, sendMessage],
      ['POST', '/api/chat/link-telegram', {}, linkTelegram],
      ['POST', '/api/chat/close', {}, closeTicket],
    ] as const)('should refuse %s %s with 403', async (method, path, payload, service) => {
      const response = await fastify.inject({
        method,
        url: `${path}?key=${KEY_B}`,
        headers: { origin: 'https://shop-b.test', cookie: COOKIE_AS_B },
        ...(payload ? { payload } : {}),
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('SESSION_PROJECT_MISMATCH');
      expect(service).not.toHaveBeenCalled();
    });

    it('should refuse a file upload with 403', async () => {
      const boundary = 'x-boundary';
      const response = await fastify.inject({
        method: 'POST',
        url: `/api/chat/upload?key=${KEY_B}`,
        headers: {
          origin: 'https://shop-b.test',
          cookie: COOKIE_AS_B,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhi\r\n--${boundary}--\r\n`,
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('SESSION_PROJECT_MISMATCH');
    });

    it('should let the session continue with the key of its own project', async () => {
      vi.mocked(getHistory).mockResolvedValue({ messages: [], hasMore: false });

      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/history?key=${KEY_A}`,
        headers: { origin: 'https://shop-a.test', cookie: COOKIE_A },
      });

      expect(response.statusCode).toBe(200);
      expect(getHistory).toHaveBeenCalledWith(SESSION, expect.any(Object));
    });

    it('should answer 500 when the session cannot be checked', async () => {
      vi.mocked(userRepository.findByWebSessionId).mockRejectedValue(new Error('db down'));

      const response = await fastify.inject({
        method: 'GET',
        url: `/api/chat/history?key=${KEY_A}`,
        headers: { origin: 'https://shop-a.test', cookie: COOKIE_A },
      });

      expect(response.statusCode).toBe(500);
      expect(getHistory).not.toHaveBeenCalled();
    });
  });
});
