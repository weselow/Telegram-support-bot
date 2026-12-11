import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../../db/__tests__/test-client.js';

const bots = vi.hoisted(
  () => new Map<number, { api: { getFile: ReturnType<typeof vi.fn> }; token: string }>()
);

vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: (projectId: number) => bots.get(projectId) ?? null,
  getSupportDesk: () => null,
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkIpRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 }),
}));

vi.mock('../../../services/geoip.service.js', () => ({
  getLocationByIp: vi.fn().mockResolvedValue({ city: 'Саратов', fullResponse: null }),
}));

import { chatRoutes } from '../chat.js';
import { mediaRoutes } from '../media.routes.js';
import { clearWidgetProjectCache } from '../../utils/widget-project.js';
import { sessionCookieNameFor } from '../../utils/session.js';
import { signMediaPath } from '../../../utils/media-url.js';

/**
 * Изоляция проектов на границе HTTP: вложения (/api/media) и переписка виджета
 * (/api/chat/*). Посетитель одного проекта не получает файл и историю другого,
 * даже подставив свою сессию или подпись под номер чужого проекта.
 */

const KEY_A = 'pk_' + 'a'.repeat(32);
const KEY_B = 'pk_' + 'b'.repeat(32);
const ORIGIN_A = 'https://shop-a.test';
const ORIGIN_B = 'https://shop-b.test';
const SESSION_A = '550e8400-e29b-41d4-a716-4466554400a1';
const SESSION_B = '550e8400-e29b-41d4-a716-4466554400b1';
const FILE_A = 'AgACAgIAAxkBAAIfile_of_project_A';
const FILE_B = 'AgACAgIAAxkBAAIfile_of_project_B';

function fakeBot(token: string) {
  return {
    api: {
      getFile: vi
        .fn()
        .mockResolvedValue({ file_id: 'x', file_unique_id: 'x', file_path: 'photos/p.jpg' }),
    },
    token,
  };
}

describe('project isolation over HTTP', () => {
  let fastify: FastifyInstance;
  let projectA: number;
  let projectB: number;
  let visitorB: string;

  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    clearWidgetProjectCache();
    const account = await testPrisma.account.create({ data: { name: 'Владелец' } });
    projectA = (
      await testPrisma.project.create({
        data: {
          accountId: account.id,
          name: 'A',
          publicKey: KEY_A,
          domains: { create: { domain: 'shop-a.test' } },
        },
      })
    ).id;
    projectB = (
      await testPrisma.project.create({
        data: {
          accountId: account.id,
          name: 'B',
          publicKey: KEY_B,
          domains: { create: { domain: 'shop-b.test' } },
        },
      })
    ).id;
    const a = await testPrisma.user.create({
      data: { projectId: projectA, webSessionId: SESSION_A, topicId: 42 },
    });
    const b = await testPrisma.user.create({
      data: { projectId: projectB, webSessionId: SESSION_B, topicId: 42 },
    });
    visitorB = b.id;
    await testPrisma.messageMap.createMany({
      data: [
        {
          userId: a.id,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          text: 'Секрет A',
          mediaFileId: FILE_A,
          mediaType: 'IMAGE',
        },
        {
          userId: b.id,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          text: 'Вопрос B',
          mediaFileId: FILE_B,
          mediaType: 'IMAGE',
        },
      ],
    });

    bots.clear();
    bots.set(projectA, fakeBot('token-a'));
    bots.set(projectB, fakeBot('token-b'));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(new Response(Buffer.from('image-bytes'))))
    );

    fastify = Fastify();
    await chatRoutes(fastify);
    mediaRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fastify.close();
  });

  describe('/api/media', () => {
    it('should give a file of project A by an address signed for project A', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: signMediaPath(FILE_A, projectA),
      });

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('image-bytes');
      expect(bots.get(projectA)?.api.getFile).toHaveBeenCalledWith(FILE_A, expect.anything());
    });

    it('should not give a file of project A by an address signed for project B', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: signMediaPath(FILE_A, projectB),
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('FILE_NOT_FOUND');
      expect(bots.get(projectA)?.api.getFile).not.toHaveBeenCalled();
      expect(bots.get(projectB)?.api.getFile).not.toHaveBeenCalled();
    });

    it('should not accept an address of project A with the project number changed to B', async () => {
      const url = signMediaPath(FILE_B, projectA).replace(
        `p=${String(projectA)}`,
        `p=${String(projectB)}`
      );

      const response = await fastify.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(404);
      expect(bots.get(projectB)?.api.getFile).not.toHaveBeenCalled();
    });
  });

  describe('/api/chat', () => {
    function chatRequest(
      method: 'GET' | 'POST',
      path: string,
      key: string,
      origin: string,
      cookie: string,
      payload?: object
    ) {
      return fastify.inject({
        method,
        url: `${path}?key=${key}`,
        headers: { origin, cookie, ...(payload ? { 'content-type': 'application/json' } : {}) },
        ...(payload ? { payload } : {}),
      });
    }

    it('should show the visitor of project A only the history of project A', async () => {
      const response = await chatRequest(
        'GET',
        '/api/chat/history',
        KEY_A,
        ORIGIN_A,
        `${sessionCookieNameFor(projectA)}=${SESSION_A}`
      );

      expect(response.statusCode).toBe(200);
      const texts = (response.json().data.messages as { text: string }[]).map((m) => m.text);
      expect(texts).toEqual(['Секрет A']);
    });

    it('should refuse the history of project B to a session of project A under the key of B', async () => {
      const response = await chatRequest(
        'GET',
        '/api/chat/history',
        KEY_B,
        ORIGIN_B,
        `${sessionCookieNameFor(projectB)}=${SESSION_A}`
      );

      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('SESSION_PROJECT_MISMATCH');
      expect(response.body).not.toContain('Секрет A');
      expect(response.body).not.toContain('Вопрос B');
    });

    it('should refuse the status to a session of project A under the key of B', async () => {
      const response = await chatRequest(
        'GET',
        '/api/chat/status',
        KEY_B,
        ORIGIN_B,
        `${sessionCookieNameFor(projectB)}=${SESSION_A}`
      );

      expect(response.statusCode).toBe(403);
    });

    it('should not write a message of a session of project A into project B', async () => {
      const response = await chatRequest(
        'POST',
        '/api/chat/message',
        KEY_B,
        ORIGIN_B,
        `${sessionCookieNameFor(projectB)}=${SESSION_A}`,
        { text: 'Подмена' }
      );

      expect(response.statusCode).toBe(403);
      expect(await testPrisma.messageMap.count({ where: { text: 'Подмена' } })).toBe(0);
    });

    it('should not close the ticket of project B with a session of project A', async () => {
      const response = await chatRequest(
        'POST',
        '/api/chat/close',
        KEY_B,
        ORIGIN_B,
        `${sessionCookieNameFor(projectB)}=${SESSION_A}`,
        { resolved: true }
      );

      expect(response.statusCode).toBe(403);
      const users = await testPrisma.user.findMany({ select: { id: true, status: true } });
      expect(users.every((user) => user.status === 'NEW')).toBe(true);
      expect(users.map((user) => user.id)).toContain(visitorB);
    });
  });
});
