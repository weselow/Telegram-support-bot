import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { getTestDatabaseUrl } from '../../../db/__tests__/test-database-url.js';
import { DEFAULT_PROJECT_ID } from '../../../constants/project.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import { checkKeyRateLimit } from '../../../services/rate-limit.service.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

// Настоящий Redis: предел частоты события о чужом домене не должен зависеть от прошлых прогонов
vi.mock('../../../services/rate-limit.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/rate-limit.service.js')>();
  return { ...actual, checkKeyRateLimit: vi.fn(actual.checkKeyRateLimit) };
});

// Create shared test prisma instance
const { testPrisma: prisma } = await vi.hoisted(async () => {
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { PrismaClient } = await import('../../../generated/prisma/client.js');
  const { getTestDatabaseUrl } = await import('../../../db/__tests__/test-database-url.js');

  const adapter = new PrismaPg({
    connectionString: getTestDatabaseUrl(),
  });

  return { testPrisma: new PrismaClient({ adapter }) };
});

// Mock the config/env module with CORS enabled
vi.mock('../../../config/env.js', async () => {
  const { getTestDatabaseUrl } = await import('../../../db/__tests__/test-database-url.js');

  return {
    env: {
      SUPPORT_DOMAIN: 'chat.clientsite.test',
      SUPPORT_GROUP_ID: '-1001234567890',
      BOT_USERNAME: 'test_bot',
      NODE_ENV: 'production',
      DATABASE_URL: getTestDatabaseUrl(),
      REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6380',
    },
  };
});

// Mock db client to use test prisma
vi.mock('../../../db/client.js', () => ({
  prisma,
  connectDatabase: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

// Mock external services
vi.mock('../../../bot/bot.js', () => ({
  bot: {
    api: {
      createForumTopic: vi.fn().mockResolvedValue({ message_thread_id: 100 }),
      sendMessage: vi.fn().mockResolvedValue({ message_id: 200 }),
      sendChatAction: vi.fn().mockResolvedValue(true),
    },
  },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 19 }),
}));

// Import after mocks
import { registerWebSocket } from '../websocket.js';
import { logger } from '../../../utils/logger.js';

describe('WebSocket CORS Integration', () => {
  let server: FastifyInstance;
  let serverAddress: string;
  let testUserId: string;
  const testSessionId = '550e8400-e29b-41d4-a716-446655440099';

  beforeAll(async () => {
    // Clean up any leftover test data first
    await prisma.messageMap.deleteMany({ where: { user: { webSessionId: testSessionId } } });
    await prisma.user.deleteMany({ where: { webSessionId: testSessionId } });

    // Create test user in real database
    const user = await prisma.user.create({
      data: {
        projectId: DEFAULT_PROJECT_ID,
        webSessionId: testSessionId,
        status: 'NEW',
        topicId: 199,
      },
    });
    testUserId = user.id;
  });

  afterAll(async () => {
    // Cleanup test user and related messages
    await prisma.messageMap.deleteMany({ where: { userId: testUserId } });
    await prisma.user.delete({ where: { id: testUserId } }).catch(() => {});
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    vi.clearAllMocks();

    server = Fastify();
    await registerWebSocket(server);
    await server.listen({ port: 0, host: '127.0.0.1' });
    const address = server.server.address();
    if (address && typeof address === 'object') {
      serverAddress = `ws://127.0.0.1:${address.port}`;
    }
  });

  afterEach(async () => {
    await server.close();
  });

  function waitForClose(ws: WebSocket, timeout = 2000): Promise<{ code: number; reason: string }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for close')), timeout);
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  function waitForOpen(ws: WebSocket, timeout = 2000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for open')), timeout);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', reject);
    });
  }

  function closeClient(ws: WebSocket): Promise<void> {
    return new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.on('close', () => resolve());
      ws.close();
    });
  }

  describe('Origin Validation', () => {
    it('should reject connection with invalid origin', async () => {
      vi.mocked(checkKeyRateLimit).mockResolvedValueOnce({ allowed: true, remaining: 0, resetInSeconds: 60 });
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
        headers: {
          origin: 'https://evil.com',
        },
      });

      const result = await waitForClose(ws);

      expect(result.code).toBe(4003);
      expect(recordProjectEvent).toHaveBeenCalledWith(DEFAULT_PROJECT_ID, {
        kind: 'WIDGET', code: 'WIDGET_FOREIGN_ORIGIN', severity: 'WARNING',
      });
      expect(result.reason).toBe('Origin not allowed');
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        { projectId: DEFAULT_PROJECT_ID, origin: 'https://evil.com' },
        'WebSocket connection rejected: origin not allowed'
      );
    });

    it('should reject connection with suffix attack origin', async () => {
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
        headers: {
          origin: 'https://evilclientsite.test',
        },
      });

      const result = await waitForClose(ws);

      expect(result.code).toBe(4003);
      expect(result.reason).toBe('Origin not allowed');
    });

    it('should allow connection with valid exact domain origin', async () => {
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
        headers: {
          origin: 'https://clientsite.test',
        },
      });

      await waitForOpen(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      await closeClient(ws);
    });

    it('should allow connection with valid subdomain origin', async () => {
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
        headers: {
          origin: 'https://www.clientsite.test',
        },
      });

      await waitForOpen(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      await closeClient(ws);
    });

    it('should allow connection with chat subdomain origin', async () => {
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
        headers: {
          origin: 'https://chat.clientsite.test',
        },
      });

      await waitForOpen(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      await closeClient(ws);
    });

    it('should reject connection without origin header', async () => {
      // Без заголовка Origin запрос не принадлежит ни одному сайту
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`);

      const result = await waitForClose(ws);

      expect(result.code).toBe(4003);
      expect(result.reason).toBe('Origin not allowed');
      expect(recordProjectEvent).not.toHaveBeenCalled();
    });
  });

  describe('Project key', () => {
    const KEY_A = 'pk_' + 'a'.repeat(32);
    const KEY_B = 'pk_' + 'b'.repeat(32);
    const sessionOfA = '550e8400-e29b-41d4-a716-4466554400a1';
    const sessionOfB = '550e8400-e29b-41d4-a716-4466554400b1';
    let accountId: number;
    let projectIds: number[] = [];

    beforeAll(async () => {
      const { clearWidgetProjectCache } = await import('../../utils/widget-project.js');
      clearWidgetProjectCache();
      const account = await prisma.account.create({ data: { name: 'Владелец двух сайтов' } });
      accountId = account.id;
      const projectA = await prisma.project.create({
        data: { accountId, name: 'A', publicKey: KEY_A, domains: { create: { domain: 'shop-a.test' } } },
      });
      const projectB = await prisma.project.create({
        data: { accountId, name: 'B', publicKey: KEY_B, domains: { create: { domain: 'shop-b.test' } } },
      });
      projectIds = [projectA.id, projectB.id];
      await prisma.user.createMany({
        data: [
          { projectId: projectA.id, webSessionId: sessionOfA, status: 'NEW', topicId: 301 },
          { projectId: projectB.id, webSessionId: sessionOfB, status: 'NEW', topicId: 302 },
        ],
      });
    });

    afterAll(async () => {
      await prisma.messageMap.deleteMany({ where: { user: { projectId: { in: projectIds } } } });
      await prisma.user.deleteMany({ where: { projectId: { in: projectIds } } });
      await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      await prisma.account.delete({ where: { id: accountId } });
    });

    function connect(key: string, session: string, origin: string): WebSocket {
      return new WebSocket(`${serverAddress}/ws/chat?key=${key}&session=${session}`, {
        headers: { origin },
      });
    }

    it('should not open the chat with the key of project A on a domain of project B', async () => {
      const result = await waitForClose(connect(KEY_A, sessionOfA, 'https://shop-b.test'));

      expect(result.code).toBe(4003);
      expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
        { projectId: projectIds[0], origin: 'https://shop-b.test' },
        'WebSocket connection rejected: origin not allowed'
      );
    });

    it('should open the chat of project A on its own domain', async () => {
      const ws = connect(KEY_A, sessionOfA, 'https://www.shop-a.test');

      await waitForOpen(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      await closeClient(ws);
    });

    it('should accept the service domain with the key of any project', async () => {
      const ws = connect(KEY_B, sessionOfB, 'https://clientsite.test');

      await waitForOpen(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
      await closeClient(ws);
    });

    it('should refuse a session of project A with the key of project B', async () => {
      const result = await waitForClose(connect(KEY_B, sessionOfA, 'https://shop-b.test'));

      expect(result.code).toBe(4005);
      expect(result.reason).toBe('Session belongs to another project');
    });

    it('should refuse a session of project A without a key, as project 1', async () => {
      const ws = new WebSocket(`${serverAddress}/ws/chat?session=${sessionOfA}`, {
        headers: { origin: 'https://clientsite.test' },
      });

      const result = await waitForClose(ws);

      expect(result.code).toBe(4005);
    });

    it('should read the session cookie of the key project only', async () => {
      const { sessionCookieNameFor } = await import('../../utils/session.js');
      const ownCookie = new WebSocket(`${serverAddress}/ws/chat?key=${KEY_B}`, {
        headers: {
          origin: 'https://shop-b.test',
          cookie: `webchat_session=${sessionOfA}; ${sessionCookieNameFor(projectIds[1] ?? 0)}=${sessionOfB}`,
        },
      });
      await waitForOpen(ownCookie);
      expect(ownCookie.readyState).toBe(WebSocket.OPEN);
      await closeClient(ownCookie);

      const foreignCookie = new WebSocket(`${serverAddress}/ws/chat?key=${KEY_B}`, {
        headers: { origin: 'https://shop-b.test', cookie: `webchat_session=${sessionOfB}` },
      });
      const result = await waitForClose(foreignCookie);

      expect(result.code).toBe(4001);
    });

    it('should close with 4004 for an unknown key', async () => {
      const result = await waitForClose(connect('pk_' + 'c'.repeat(32), sessionOfA, 'https://shop-a.test'));

      expect(result.code).toBe(4004);
      expect(result.reason).toBe('Unknown widget key');
    });
  });
});

describe('WebSocket CORS in Development', () => {
  let server: FastifyInstance;
  let serverAddress: string;
  let testUserId: string;
  const testSessionId = '550e8400-e29b-41d4-a716-446655440098';

  // Re-use shared prisma for dev tests (same database, different test user)
  const prismaDev = prisma;

  beforeAll(async () => {
    vi.resetModules();

    // Clean up any leftover test data first
    await prismaDev.messageMap.deleteMany({ where: { user: { webSessionId: testSessionId } } });
    await prismaDev.user.deleteMany({ where: { webSessionId: testSessionId } });

    // Create test user
    const user = await prismaDev.user.create({
      data: {
        projectId: DEFAULT_PROJECT_ID,
        webSessionId: testSessionId,
        status: 'NEW',
        topicId: 198,
      },
    });
    testUserId = user.id;
  });

  afterAll(async () => {
    await prismaDev.messageMap.deleteMany({ where: { userId: testUserId } });
    await prismaDev.user.delete({ where: { id: testUserId } }).catch(() => {});
    // Don't disconnect - using shared prisma instance from main test block
  });

  beforeEach(async () => {
    vi.resetModules();

    // Re-mock with development mode
    vi.doMock('../../../config/env.js', () => ({
      env: {
        SUPPORT_DOMAIN: 'chat.clientsite.test',
        SUPPORT_GROUP_ID: '-1001234567890',
        BOT_USERNAME: 'test_bot',
        NODE_ENV: 'development',
        DATABASE_URL: getTestDatabaseUrl(),
        REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6380',
      },
    }));

    vi.doMock('../../../db/client.js', () => ({
      prisma: prismaDev,
      connectDatabase: vi.fn(),
      disconnectDatabase: vi.fn(),
    }));

    vi.doMock('../../../bot/bot.js', () => ({
      bot: {
        api: {
          sendMessage: vi.fn().mockResolvedValue({ message_id: 200 }),
          sendChatAction: vi.fn().mockResolvedValue(true),
        },
      },
    }));

    vi.doMock('../../../utils/logger.js', () => ({
      logger: {
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
      },
    }));

    vi.doMock('../../../services/rate-limit.service.js', () => ({
      checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 19 }),
    }));

    const { registerWebSocket: registerWebSocketDev } = await import('../websocket.js');

    server = Fastify();
    await registerWebSocketDev(server);
    await server.listen({ port: 0, host: '127.0.0.1' });
    const address = server.server.address();
    if (address && typeof address === 'object') {
      serverAddress = `ws://127.0.0.1:${address.port}`;
    }
  });

  afterEach(async () => {
    await server.close();
    vi.resetModules();
  });

  function waitForOpen(ws: WebSocket, timeout = 2000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for open')), timeout);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', reject);
    });
  }

  function closeClient(ws: WebSocket): Promise<void> {
    return new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.on('close', () => resolve());
      ws.close();
    });
  }

  it('should allow localhost in development mode', async () => {
    const ws = new WebSocket(`${serverAddress}/ws/chat?session=${testSessionId}`, {
      headers: {
        origin: 'http://localhost:5173',
      },
    });

    await waitForOpen(ws);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    await closeClient(ws);
  });
});
