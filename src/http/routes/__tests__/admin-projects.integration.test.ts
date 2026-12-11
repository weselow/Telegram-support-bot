import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  testPrisma,
} from '../../../db/__tests__/test-client.js';
import { closeRedisClient, getRedisClient } from '../../../config/redis-client.js';
import { generatePublicKey } from '../../../db/repositories/project.repository.js';
import { createAdminSession } from '../../../services/admin-session.service.js';
import { adminRoutes } from '../admin/index.js';

vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: () => ({}) }));

let tgCounter = 900_000;

async function newAccount(
  status: 'APPROVED' | 'PENDING',
  projectLimit: number | null = null
): Promise<{ id: number; cookie: string }> {
  tgCounter += 1;
  const account = await testPrisma.account.create({
    data: { tgUserId: BigInt(tgCounter), status, projectLimit },
  });
  const token = await createAdminSession(account.id);
  return { id: account.id, cookie: `admin_session=${token}` };
}

async function newProject(accountId: number, name = 'Сайт'): Promise<number> {
  const project = await testPrisma.project.create({
    data: { accountId, name, publicKey: generatePublicKey() },
  });
  return project.id;
}

async function clearSessions(): Promise<void> {
  const redis = getRedisClient();
  const keys = await redis.keys('admin:session:*');
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}

describe('admin projects (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await connectTestDatabase();
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await clearSessions();
    await closeRedisClient();
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    await clearSessions();
  });

  function create(cookie: string, name: string, domains: string[] = ['site.example']) {
    return app.inject({
      method: 'POST',
      url: '/api/admin/projects',
      headers: { cookie },
      payload: { name, domains },
    });
  }

  function wizardOf(cookie: string, projectId: number) {
    return app.inject({
      url: `/api/admin/projects/${String(projectId)}/wizard`,
      headers: { cookie },
    });
  }

  function saveSite(cookie: string, projectId: number, payload: Record<string, unknown>) {
    return app.inject({
      method: 'PUT',
      url: `/api/admin/projects/${String(projectId)}/wizard/site`,
      headers: { cookie },
      payload,
    });
  }

  async function storedDomains(projectId: number): Promise<string[]> {
    const rows = await testPrisma.projectDomain.findMany({
      where: { projectId },
      orderBy: { domain: 'asc' },
    });
    return rows.map((row) => row.domain);
  }

  it('should create a project with cyrillic domains and reopen the wizard on the next step', async () => {
    const owner = await newAccount('APPROVED');

    const created = await create(owner.cookie, 'Мебель Дом', [
      'https://Мебель-Дом.рф/catalog',
      'www.mebel-dom.example',
    ]);
    const { id } = created.json<{ data: { id: number } }>().data;
    const wizard = await wizardOf(owner.cookie, id);

    expect(created.statusCode).toBe(201);
    expect(await storedDomains(id)).toEqual([
      'www.mebel-dom.example',
      'xn----9sbkbb0bdgr1l.xn--p1ai',
    ]);
    expect(wizard.json()).toEqual({
      success: true,
      data: {
        projectId: id,
        name: 'Мебель Дом',
        domains: ['мебель-дом.рф', 'www.mebel-dom.example'],
        steps: { site: true, bot: false, group: false, snippet: false, 'first-message': false },
        current: 'bot',
        bot: null,
      },
    });
  });

  it('should save the site step again with exactly the sent domains', async () => {
    const owner = await newAccount('APPROVED');
    const created = await create(owner.cookie, 'Сайт', ['old.example', 'kept.example']);
    const { id } = created.json<{ data: { id: number } }>().data;

    const saved = await saveSite(owner.cookie, id, {
      name: 'Новое имя',
      domains: ['kept.example', 'мебель-дом.рф'],
    });
    const wizard = await wizardOf(owner.cookie, id);

    expect(saved.statusCode).toBe(200);
    expect(await storedDomains(id)).toEqual(['kept.example', 'xn----9sbkbb0bdgr1l.xn--p1ai']);
    expect(wizard.json()).toMatchObject({
      data: { name: 'Новое имя', domains: ['kept.example', 'мебель-дом.рф'], current: 'bot' },
    });
  });

  it('should keep the domains in the entered order, not alphabetical', async () => {
    const owner = await newAccount('APPROVED');
    const created = await create(owner.cookie, 'Сайт', ['b.example', 'c.example', 'a.example']);
    const { id } = created.json<{ data: { id: number } }>().data;

    const first = await wizardOf(owner.cookie, id);
    const saved = await saveSite(owner.cookie, id, {
      name: 'Сайт',
      domains: ['c.example', 'new.example', 'b.example'],
    });
    const second = await wizardOf(owner.cookie, id);

    expect(created.json()).toMatchObject({ data: { domain: 'b.example' } });
    expect(saved.json()).toMatchObject({
      data: { domains: ['c.example', 'new.example', 'b.example'] },
    });
    expect(first.json()).toMatchObject({
      data: { domains: ['b.example', 'c.example', 'a.example'] },
    });
    expect(second.json()).toMatchObject({
      data: { domains: ['c.example', 'new.example', 'b.example'] },
    });
  });

  it('should show the first entered domain in the project list', async () => {
    const owner = await newAccount('APPROVED');
    const created = await create(owner.cookie, 'Сайт', ['zeta.example', 'alpha.example']);
    const { id } = created.json<{ data: { id: number } }>().data;
    const before = await app.inject({
      url: '/api/admin/projects',
      headers: { cookie: owner.cookie },
    });
    await saveSite(owner.cookie, id, { name: 'Сайт', domains: ['alpha.example', 'zeta.example'] });
    const after = await app.inject({
      url: '/api/admin/projects',
      headers: { cookie: owner.cookie },
    });

    expect(before.json()).toMatchObject({ data: { projects: [{ id, domain: 'zeta.example' }] } });
    expect(after.json()).toMatchObject({ data: { projects: [{ id, domain: 'alpha.example' }] } });
  });

  it('should hide the wizard of a foreign project behind 404 and change nothing', async () => {
    const owner = await newAccount('APPROVED');
    const stranger = await newAccount('APPROVED');
    const foreign = await newProject(stranger.id, 'Чужой');

    const read = await wizardOf(owner.cookie, foreign);
    const write = await saveSite(owner.cookie, foreign, {
      name: 'Взлом',
      domains: ['evil.example'],
    });

    expect(read.statusCode).toBe(404);
    expect(write.statusCode).toBe(404);
    expect(read.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    expect(await storedDomains(foreign)).toEqual([]);
    expect(await testPrisma.project.findUniqueOrThrow({ where: { id: foreign } })).toMatchObject({
      name: 'Чужой',
      wizardSteps: null,
    });
  });

  it('should not let concurrent creations go over the limit', async () => {
    const owner = await newAccount('APPROVED', 3);
    await newProject(owner.id);

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) => create(owner.cookie, `Сайт ${String(index)}`))
    );

    const codes = responses.map((response) => response.statusCode).sort();
    expect(codes).toEqual([201, 201, 409, 409, 409, 409]);
    expect(await testPrisma.project.count({ where: { accountId: owner.id } })).toBe(3);
  });

  it('should refuse the creation over the limit with 409', async () => {
    const owner = await newAccount('APPROVED', 1);
    await newProject(owner.id);

    const response = await create(owner.cookie, 'Второй');

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'PROJECT_LIMIT_REACHED' } });
  });

  it('should create a project for the account and give it in the list', async () => {
    const owner = await newAccount('APPROVED');

    const created = await create(owner.cookie, '  Мебель Дом ');
    const list = await app.inject({
      url: '/api/admin/projects',
      headers: { cookie: owner.cookie },
    });

    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ data: { id: number } }>().data;
    const stored = await testPrisma.project.findUniqueOrThrow({ where: { id } });
    expect(stored).toMatchObject({ accountId: owner.id, name: 'Мебель Дом' });
    expect(stored.publicKey).toMatch(/^pk_[0-9a-f]{32}$/);
    expect(list.json()).toEqual({
      success: true,
      data: {
        projects: [
          {
            id,
            name: 'Мебель Дом',
            domain: 'site.example',
            connection: null,
            openTickets: 0,
            deletable: true,
          },
        ],
        limit: { used: 1, max: 5 },
      },
    });
  });

  it('should refuse a not admitted account (PENDING) and create nothing', async () => {
    const applicant = await newAccount('PENDING');

    const response = await create(applicant.cookie, 'Сайт');

    expect(response.statusCode).toBe(403);
    expect(await testPrisma.project.count({ where: { accountId: applicant.id } })).toBe(0);
  });

  it('should count open tickets and take the first domain in one list', async () => {
    const owner = await newAccount('APPROVED');
    const first = await newProject(owner.id, 'Первый');
    const second = await newProject(owner.id, 'Второй');
    await testPrisma.projectDomain.create({
      data: { projectId: first, domain: 'b.example', position: 0 },
    });
    await testPrisma.projectDomain.create({
      data: { projectId: first, domain: 'a.example', position: 1 },
    });
    await testPrisma.telegramConnection.create({
      data: {
        projectId: first,
        botId: 123n,
        botUsername: 'first_bot',
        botTokenEncrypted: 'x',
        webhookSecret: 'y',
        groupId: -100123n,
        status: 'GROUP_LOST',
      },
    });
    const statuses = ['NEW', 'IN_PROGRESS', 'WAITING_CLIENT', 'CLOSED'] as const;
    for (const [index, status] of statuses.entries()) {
      await testPrisma.user.create({
        data: { projectId: first, webSessionId: `s-${String(index)}`, status },
      });
    }
    await testPrisma.user.create({
      data: { projectId: second, webSessionId: 's-closed', status: 'CLOSED' },
    });

    const response = await app.inject({
      url: '/api/admin/projects',
      headers: { cookie: owner.cookie },
    });

    expect(response.json<{ data: { projects: unknown[] } }>().data.projects).toEqual([
      {
        id: first,
        name: 'Первый',
        domain: 'b.example',
        connection: { status: 'GROUP_LOST', hasGroup: true, botUsername: 'first_bot' },
        openTickets: 3,
        deletable: true,
      },
      {
        id: second,
        name: 'Второй',
        domain: null,
        connection: null,
        openTickets: 0,
        deletable: true,
      },
    ]);
  });

  it('should give the own project and hide foreign and missing ones behind the same 404', async () => {
    const owner = await newAccount('APPROVED');
    const stranger = await newAccount('APPROVED');
    const own = await newProject(owner.id, 'Свой');
    const foreign = await newProject(stranger.id, 'Чужой');

    const [ownResponse, foreignResponse, missingResponse] = await Promise.all(
      [own, foreign, foreign + 1000].map((id) =>
        app.inject({ url: `/api/admin/projects/${String(id)}`, headers: { cookie: owner.cookie } })
      )
    );

    expect(ownResponse.statusCode).toBe(200);
    expect(ownResponse.json()).toMatchObject({ data: { id: own, name: 'Свой' } });
    expect(foreignResponse.statusCode).toBe(404);
    expect(missingResponse.statusCode).toBe(404);
    expect(foreignResponse.json()).toEqual(missingResponse.json());
  });
  /** Проект с обращением, историей, перепиской, ссылкой входа, журналом, доменом и связкой */
  async function newFilledProject(accountId: number, name: string, tag: string) {
    const projectId = await newProject(accountId, name);
    const user = await testPrisma.user.create({
      data: { projectId, webSessionId: `session-${tag}`, status: 'NEW' },
    });
    await testPrisma.ticketEvent.create({ data: { userId: user.id, eventType: 'OPENED' } });
    await testPrisma.messageMap.create({
      data: { userId: user.id, direction: 'USER_TO_SUPPORT', channel: 'WEB', text: 'Привет' },
    });
    await testPrisma.webLinkToken.create({
      data: { userId: user.id, token: `token-${tag}`, expiresAt: new Date(Date.now() + 60_000) },
    });
    await testPrisma.projectEvent.create({
      data: {
        projectId,
        userId: user.id,
        severity: 'WARNING',
        kind: 'DELIVERY',
        code: 'TEST',
        message: 'Сбой доставки',
      },
    });
    await testPrisma.projectDomain.create({ data: { projectId, domain: `${tag}.example` } });
    await testPrisma.telegramConnection.create({
      data: {
        projectId,
        botId: BigInt(projectId) + 5_000_000n,
        botUsername: `${tag}_bot`,
        botTokenEncrypted: 'x',
        webhookSecret: `secret-${tag}`,
      },
    });
    return { projectId, userId: user.id };
  }

  async function leftOf(projectId: number, userId: string) {
    return {
      projects: await testPrisma.project.count({ where: { id: projectId } }),
      users: await testPrisma.user.count({ where: { projectId } }),
      ticketEvents: await testPrisma.ticketEvent.count({ where: { userId } }),
      messages: await testPrisma.messageMap.count({ where: { userId } }),
      linkTokens: await testPrisma.webLinkToken.count({ where: { userId } }),
      projectEvents: await testPrisma.projectEvent.count({ where: { projectId } }),
      domains: await testPrisma.projectDomain.count({ where: { projectId } }),
      connections: await testPrisma.telegramConnection.count({ where: { projectId } }),
    };
  }

  function remove(cookie: string, projectId: number, confirmName: string) {
    return app.inject({
      method: 'DELETE',
      url: `/api/admin/projects/${String(projectId)}`,
      headers: { cookie },
      payload: { confirmName },
    });
  }

  it('should delete the project with everything it owns and keep the project of another account', async () => {
    const owner = await newAccount('APPROVED');
    const stranger = await newAccount('APPROVED');
    const doomed = await newFilledProject(owner.id, 'Мебель Дом', 'doomed');
    const kept = await newFilledProject(stranger.id, 'Кухни', 'kept');

    const response = await remove(owner.cookie, doomed.projectId, 'Мебель Дом');

    expect(response.statusCode).toBe(200);
    expect(await leftOf(doomed.projectId, doomed.userId)).toEqual({
      projects: 0,
      users: 0,
      ticketEvents: 0,
      messages: 0,
      linkTokens: 0,
      projectEvents: 0,
      domains: 0,
      connections: 0,
    });
    expect(await leftOf(kept.projectId, kept.userId)).toEqual({
      projects: 1,
      users: 1,
      ticketEvents: 1,
      messages: 1,
      linkTokens: 1,
      projectEvents: 1,
      domains: 1,
      connections: 1,
    });
    const again = await remove(owner.cookie, doomed.projectId, 'Мебель Дом');
    expect(again.statusCode).toBe(404);
  });

  it('should not let another account delete the project', async () => {
    const owner = await newAccount('APPROVED');
    const stranger = await newAccount('APPROVED');
    const own = await newFilledProject(owner.id, 'Мебель Дом', 'own');

    const response = await remove(stranger.cookie, own.projectId, 'Мебель Дом');

    expect(response.statusCode).toBe(404);
    expect(await testPrisma.project.count({ where: { id: own.projectId } })).toBe(1);
  });
});
