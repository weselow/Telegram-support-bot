import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  testPrisma,
} from '../../db/__tests__/test-client.js';
import { closeRedisClient, getRedisClient } from '../../config/redis-client.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { adminRoutes } from '../../http/routes/admin/index.js';
import { decideLogin, openLoginLink } from '../admin-login.service.js';

// Служебный бот в Telegram не запускается: маршрут входа проверяет только, что он есть
vi.mock('../../bot/service-bot.js', () => ({ getServiceBot: () => ({}) }));

/** Владелец сервиса из integration-setup.ts (SERVICE_OWNER_TG_IDS) */
const SERVICE_OWNER_ID = 111111111;

let ipCounter = 0;

function cookieFrom(response: LightMyRequestResponse, name: string): string | null {
  const header = response.headers['set-cookie'];
  const all = Array.isArray(header) ? header : header ? [header] : [];
  const line = all.find((cookie) => cookie.startsWith(`${name}=`));
  return line ? (line.split(';')[0]?.slice(name.length + 1) ?? null) : null;
}

async function clearAdminKeys(): Promise<void> {
  const redis = getRedisClient();
  const keys = [...(await redis.keys('admin:*')), ...(await redis.keys('rate:admin-login:*'))];
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}

describe('admin login (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await connectTestDatabase();
    app = Fastify({ trustProxy: 1 });
    await app.register(adminRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await clearAdminKeys();
    await closeRedisClient();
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    await clearAdminKeys();
  });

  async function startLogin(): Promise<{ token: string; waitSecret: string }> {
    ipCounter += 1;
    const response = await app.inject({
      method: 'POST',
      url: '/api/admin/auth/login',
      headers: { 'x-forwarded-for': `198.51.100.${String(ipCounter)}`, 'user-agent': 'Chrome/131' },
    });
    const link = response.json<{ data: { link: string } }>().data.link;
    return {
      token: link.split('start=login_')[1] ?? '',
      waitSecret: cookieFrom(response, 'admin_login_wait') ?? '',
    };
  }

  function status(waitSecret: string) {
    return app.inject({
      method: 'GET',
      url: '/api/admin/auth/login/status',
      headers: { cookie: `admin_login_wait=${waitSecret}` },
    });
  }

  function me(session: string) {
    return app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie: `admin_session=${session}` },
    });
  }

  /** Вход целиком: ссылка, «Старт», «Войти», опрос; токен сессии или null */
  async function signIn(user: { id: number; username?: string; firstName: string }) {
    const { token, waitSecret } = await startLogin();
    const opened = await openLoginLink(token, BigInt(user.id));
    if (opened.status !== 'opened') throw new Error(`link not opened: ${opened.status}`);
    const decision = await decideLogin(opened.request.requestId, user, 'confirm');
    const response = await status(waitSecret);
    return { decision, response, session: cookieFrom(response, 'admin_session') };
  }

  it('should let the service owner in as an approved account', async () => {
    const { session } = await signIn({
      id: SERVICE_OWNER_ID,
      username: 'Boss',
      firstName: 'Виктор',
    });

    const response = await me(session ?? '');

    expect(response.statusCode).toBe(200);
    const data = response.json<{ data: { role: string; account: Record<string, unknown> } }>().data;
    expect(data.role).toBe('service_owner');
    expect(data.account.status).toBe('APPROVED');
    expect(data.account.tgUsername).toBe('boss');
    expect(data.account.lastLoginAt).not.toBeNull();
  });

  it('should match the invited account by @name and write down the Telegram number', async () => {
    const invited = await accountRepository.create({
      tgUsername: '@Invited_Owner',
      status: 'APPROVED',
    });

    const { session } = await signIn({
      id: 222333444,
      username: 'INVITED_owner',
      firstName: 'Пётр',
    });

    const stored = await testPrisma.account.findUniqueOrThrow({ where: { id: invited.id } });
    expect(stored.tgUserId).toBe(222333444n);
    expect(stored.lastLoginAt).not.toBeNull();
    const data = (await me(session ?? '')).json<{ data: { account: { id: number } } }>().data;
    expect(data.account.id).toBe(invited.id);
  });

  it('should find the invitation even when an older account kept the same @name', async () => {
    await accountRepository.create({ tgUserId: 777000111n, tgUsername: 'shared_name' });
    const invited = await accountRepository.create({ tgUsername: 'shared_name', status: 'APPROVED' });

    const { session } = await signIn({ id: 888000111, username: 'Shared_Name', firstName: 'Ольга' });

    const data = (await me(session ?? '')).json<{ data: { account: { id: number } } }>().data;
    expect(data.account.id).toBe(invited.id);
  });

  it('should approve the service owner who had filed an application', async () => {
    const pending = await accountRepository.create({
      tgUserId: BigInt(SERVICE_OWNER_ID),
      status: 'PENDING',
    });

    const { session } = await signIn({ id: SERVICE_OWNER_ID, firstName: 'Виктор' });

    const data = (await me(session ?? '')).json<{
      data: { account: { id: number; status: string } };
    }>().data;
    expect(data.account).toEqual(expect.objectContaining({ id: pending.id, status: 'APPROVED' }));
  });

  it('should turn a stranger into a pending application with a session', async () => {
    const { session } = await signIn({ id: 333444555, firstName: 'Анна' });

    const data = (await me(session ?? '')).json<{
      data: { role: string; account: { status: string; tgUsername: string | null } };
    }>().data;
    expect(data.role).toBe('owner');
    expect(data.account.status).toBe('PENDING');
    expect(data.account.tgUsername).toBeNull();
  });

  it('should not let a blocked account in', async () => {
    await accountRepository.create({ tgUserId: 444555666n, status: 'BLOCKED' });

    const { decision, response, session } = await signIn({ id: 444555666, firstName: 'Олег' });

    expect(decision.status).toBe('blocked');
    expect(response.json()).toEqual({ success: true, data: { status: 'blocked' } });
    expect(session).toBeNull();
  });

  it('should open a link once', async () => {
    const { token } = await startLogin();

    expect((await openLoginLink(token, 555666777n)).status).toBe('opened');
    expect((await openLoginLink(token, 555666777n)).status).toBe('reused');
    expect((await openLoginLink(token, 999888777n)).status).toBe('reused');
  });

  it('should refuse an expired link', async () => {
    const { token } = await startLogin();
    const redis = getRedisClient();
    for (const key of await redis.keys('admin:login:*')) {
      await redis.pexpire(key, 1);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect((await openLoginLink(token, 555666777n)).status).toBe('expired');
  });

  it('should keep the session sliding and end it on logout', async () => {
    const { session } = await signIn({ id: SERVICE_OWNER_ID, firstName: 'Виктор' });
    const redis = getRedisClient();
    const [sessionKey] = await redis.keys('admin:session:*');
    await redis.expire(sessionKey ?? '', 100);

    expect((await me(session ?? '')).statusCode).toBe(200);
    expect(await redis.ttl(sessionKey ?? '')).toBeGreaterThan(29 * 24 * 60 * 60);

    await app.inject({
      method: 'POST',
      url: '/api/admin/auth/logout',
      headers: { cookie: `admin_session=${session ?? ''}` },
    });
    expect((await me(session ?? '')).statusCode).toBe(401);
  });

  it('should store an empty @name as NULL', async () => {
    const account = await accountRepository.create({ tgUsername: '  @ ' });

    expect(account.tgUsername).toBeNull();
  });
});
