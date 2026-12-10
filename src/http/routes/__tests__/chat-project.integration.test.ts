import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../../db/__tests__/test-client.js';
import { DEFAULT_PROJECT_ID } from '../../../constants/project.js';

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkIpRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 }),
}));

vi.mock('../../../services/geoip.service.js', () => ({
  getLocationByIp: vi.fn().mockResolvedValue({ city: 'Саратов', fullResponse: null }),
}));

import { chatRoutes } from '../chat.js';
import { clearWidgetProjectCache } from '../../utils/widget-project.js';

const KEY_A = 'pk_' + 'a'.repeat(32);
const KEY_B = 'pk_' + 'b'.repeat(32);
const SESSION = '550e8400-e29b-41d4-a716-4466554400c1';

describe('chat init with a project key (real database)', () => {
  let fastify: FastifyInstance;
  let projectA: number;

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
    const a = await testPrisma.project.create({
      data: {
        accountId: account.id,
        name: 'A',
        publicKey: KEY_A,
        domains: { create: { domain: 'shop-a.test' } },
      },
    });
    await testPrisma.project.create({
      data: {
        accountId: account.id,
        name: 'B',
        publicKey: KEY_B,
        domains: { create: { domain: 'shop-b.test' } },
      },
    });
    projectA = a.id;

    fastify = Fastify();
    await chatRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  function init(key: string | null, origin: string, cookie?: string) {
    return fastify.inject({
      method: 'POST',
      url: key ? `/api/chat/init?key=${key}` : '/api/chat/init',
      headers: {
        origin,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      payload: { pageUrl: `${origin}/catalog` },
    });
  }

  it('should create the visitor in the project of the key', async () => {
    const response = await init(KEY_A, 'https://shop-a.test');

    expect(response.statusCode).toBe(200);
    const { sessionId } = response.json().data as { sessionId: string };
    const visitor = await testPrisma.user.findUnique({ where: { webSessionId: sessionId } });
    expect(visitor?.projectId).toBe(projectA);
    expect(visitor?.sourceUrl).toBe('https://shop-a.test/catalog');
  });

  it('should not open the chat with the key of project A on a domain of project B', async () => {
    const response = await init(KEY_A, 'https://shop-b.test');

    expect(response.statusCode).toBe(403);
    expect(await testPrisma.user.count()).toBe(0);
  });

  it('should refuse to continue a session of project A with the key of project B', async () => {
    await init(KEY_A, 'https://shop-a.test', `webchat_session=${SESSION}`);

    const response = await init(KEY_B, 'https://shop-b.test', `webchat_session=${SESSION}`);

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('SESSION_PROJECT_MISMATCH');
    const visitors = await testPrisma.user.findMany();
    expect(visitors).toHaveLength(1);
    expect(visitors[0]?.projectId).toBe(projectA);
  });

  it('should keep the old embed code without a key in project 1', async () => {
    await testPrisma.project.update({
      where: { id: DEFAULT_PROJECT_ID },
      data: { allowAnyOrigin: true },
    });

    const response = await init(null, 'https://legacy-site.example');

    expect(response.statusCode).toBe(200);
    const { sessionId } = response.json().data as { sessionId: string };
    const visitor = await testPrisma.user.findUnique({ where: { webSessionId: sessionId } });
    expect(visitor?.projectId).toBe(DEFAULT_PROJECT_ID);

    await testPrisma.project.update({
      where: { id: DEFAULT_PROJECT_ID },
      data: { allowAnyOrigin: false },
    });
  });

  it('should answer 404 for a key no project has', async () => {
    const response = await init('pk_' + 'c'.repeat(32), 'https://shop-a.test');

    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
  });
});
