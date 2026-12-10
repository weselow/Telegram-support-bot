import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { GrammyError } from 'grammy';
import type { Account, AccountStatus } from '../../../generated/prisma/client.js';
import { createFakeRedis } from '../../../services/__tests__/fake-redis.js';

const { env, redisRef, store, sendMessage } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n, 222n],
  },
  redisRef: { current: null as unknown },
  store: { accounts: new Map<number, Account>(), projectCounts: new Map<number, number>() },
  sendMessage: vi.fn(),
}));

vi.mock('../../../config/env.js', () => ({ env }));
vi.mock('../../../config/redis-client.js', () => ({ getRedisClient: () => redisRef.current }));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
// Маршруты проектов: бот проекта для вложений владельца и остановка бота при удалении
vi.mock('../../../bot/bot-registry.js', () => ({ getProjectBot: vi.fn(), stopProjectBot: vi.fn() }));
vi.mock('../../../db/repositories/account.repository.js', () => {
  const normalize = (name: string) => name.trim().replace(/^@/, '').toLowerCase();
  const all = () => [...store.accounts.values()];
  const save = (account: Account) => {
    store.accounts.set(account.id, account);
    return account;
  };
  return {
    normalizeTgUsername: normalize,
    accountRepository: {
      findById: vi.fn((id: number) => Promise.resolve(store.accounts.get(id) ?? null)),
      changeStatus: vi.fn((id: number, from: AccountStatus, to: AccountStatus) => {
        const found = store.accounts.get(id);
        if (found?.status !== from) return Promise.resolve(false);
        save({ ...found, status: to });
        return Promise.resolve(true);
      }),
      findApplications: vi.fn(() =>
        Promise.resolve(
          all()
            .filter((a) => a.status === 'PENDING' && a.requestSite !== null)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        )
      ),
      findWithAccess: vi.fn(() =>
        Promise.resolve(
          all()
            .filter((a) => a.status !== 'PENDING')
            .map((a) => ({ ...a, _count: { projects: store.projectCounts.get(a.id) ?? 0 } }))
        )
      ),
      findLatestSignedInByTgUsername: vi.fn((name: string) =>
        Promise.resolve(
          all()
            .filter((a) => a.tgUsername === normalize(name) && a.tgUserId !== null)
            .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null
        )
      ),
      findInvitationByTgUsername: vi.fn((name: string) =>
        Promise.resolve(
          all().find((a) => a.tgUsername === normalize(name) && a.tgUserId === null) ?? null
        )
      ),
      create: vi.fn((data: { tgUsername: string; status: AccountStatus }) => {
        const id = Math.max(0, ...store.accounts.keys()) + 1;
        return Promise.resolve(
          save({
            id,
            tgUserId: null,
            tgUsername: data.tgUsername,
            name: null,
            status: data.status,
            requestSite: null,
            requestNote: null,
            lastLoginAt: null,
            projectLimit: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
        );
      }),
      updateProjectLimit: vi.fn((id: number, projectLimit: number | null) => {
        const found = store.accounts.get(id);
        if (!found) return Promise.resolve(false);
        save({ ...found, projectLimit });
        return Promise.resolve(true);
      }),
      saveApplication: vi.fn((id: number, site: string, note: string | null) => {
        const found = store.accounts.get(id);
        if (found?.status !== 'PENDING') return Promise.resolve(null);
        const first = found.requestSite === null;
        save({ ...found, requestSite: site, requestNote: note });
        return Promise.resolve(first ? 'first' : 'again');
      }),
    },
  };
});

import { adminRoutes } from '../admin/index.js';
import { createAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { getServiceBot } from '../../../bot/service-bot.js';
import { logger } from '../../../utils/logger.js';
import { captureError } from '../../../config/sentry.js';
import { messages } from '../../../config/messages.js';

function account(overrides: Partial<Account> & { id: number }): Account {
  return {
    tgUserId: BigInt(1000 + overrides.id),
    tgUsername: `user_${String(overrides.id)}`,
    name: null,
    status: 'APPROVED',
    requestSite: null,
    requestNote: null,
    lastLoginAt: null,
    projectLimit: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

const SERVICE_OWNER = account({ id: 1, tgUserId: 111n, tgUsername: 'viktor', name: 'Виктор' });
const SECOND_OWNER = account({ id: 2, tgUserId: 222n, tgUsername: 'second_owner' });
const OWNER = account({ id: 3, tgUsername: 'anna_manager', projectLimit: 7 });
const APPLICANT = account({
  id: 4,
  tgUserId: 444n,
  tgUsername: 'olga_kuhni',
  name: 'Ольга',
  status: 'PENDING',
  requestSite: 'kuhni.example',
  requestNote: 'Делаем кухни',
  createdAt: new Date('2026-12-09T11:20:00Z'),
});
const NEWCOMER = account({ id: 5, tgUserId: 555n, status: 'PENDING' });
const BLOCKED = account({
  id: 6,
  status: 'BLOCKED',
  lastLoginAt: new Date('2026-11-12T18:20:00Z'),
});
const INVITED = account({ id: 7, tgUserId: null, tgUsername: 'sergey_k' });

type Reply = Awaited<ReturnType<FastifyInstance['inject']>>;

function errorCode(response: Reply): string | undefined {
  return response.json<{ error?: { code: string } }>().error?.code;
}

describe('admin-service', () => {
  let app: FastifyInstance;
  const sessions = new Map<number, string>();

  beforeEach(async () => {
    vi.clearAllMocks();
    redisRef.current = createFakeRedis();
    store.accounts.clear();
    store.projectCounts.clear();
    for (const item of [
      SERVICE_OWNER,
      SECOND_OWNER,
      OWNER,
      APPLICANT,
      NEWCOMER,
      BLOCKED,
      INVITED,
    ]) {
      store.accounts.set(item.id, item);
    }
    store.projectCounts.set(OWNER.id, 2);
    sendMessage.mockResolvedValue({});
    vi.mocked(getServiceBot).mockReturnValue({ api: { sendMessage } } as never);
    sessions.clear();
    for (const id of [1, 2, 3, 4, 5, 6]) {
      sessions.set(id, await createAdminSession(id));
    }
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  function call(
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    asAccount: number | null,
    payload?: unknown
  ) {
    const cookie = asAccount === null ? undefined : sessions.get(asAccount);
    return app.inject({
      method,
      url,
      headers: cookie ? { cookie: `admin_session=${cookie}` } : {},
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }

  describe('access to /api/admin/service/*', () => {
    const ROUTES: [string, 'GET' | 'POST' | 'PATCH', string, unknown][] = [
      ['list', 'GET', '/api/admin/service/accounts', undefined],
      ['decision', 'POST', '/api/admin/service/accounts/5/approve', undefined],
      ['invitation', 'POST', '/api/admin/service/invitations', { username: 'new_person' }],
      ['project limit', 'PATCH', '/api/admin/service/accounts/3', { projectLimit: 10 }],
    ];

    it.each(ROUTES)('should refuse the %s without a session', async (_name, method, url, body) => {
      const response = await call(method, url, null, body);

      expect(response.statusCode).toBe(401);
    });

    it.each(ROUTES)(
      'should refuse the %s to a pending account',
      async (_name, method, url, body) => {
        const response = await call(method, url, NEWCOMER.id, body);

        expect(response.statusCode).toBe(403);
        expect(errorCode(response)).toBe('ACCOUNT_NOT_APPROVED');
      }
    );

    it.each(ROUTES)(
      'should hide the %s from a project owner behind 404',
      async (_name, method, url, body) => {
        const response = await call(method, url, OWNER.id, body);

        expect(response.statusCode).toBe(404);
        expect(errorCode(response)).toBe('NOT_FOUND');
        expect(accountRepository.changeStatus).not.toHaveBeenCalled();
        expect(accountRepository.create).not.toHaveBeenCalled();
        expect(accountRepository.updateProjectLimit).not.toHaveBeenCalled();
      }
    );

    it.each(ROUTES)('should open the %s to the service owner', async (_name, method, url, body) => {
      const response = await call(method, url, SERVICE_OWNER.id, body);

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('GET /api/admin/service/accounts', () => {
    it('should list submitted applications and accounts with access', async () => {
      store.accounts.set(8, account({ id: 8, status: 'PENDING', createdAt: new Date() }));

      const response = await call('GET', '/api/admin/service/accounts', SERVICE_OWNER.id);

      const { data } = response.json<{
        data: { applications: unknown[]; accounts: unknown[]; defaultProjectLimit: number };
      }>();
      expect(data.defaultProjectLimit).toBe(5);
      expect(data.applications).toEqual([
        {
          id: 4,
          tgUsername: 'olga_kuhni',
          name: 'Ольга',
          requestSite: 'kuhni.example',
          requestNote: 'Делаем кухни',
          createdAt: '2026-12-09T11:20:00.000Z',
        },
      ]);
      expect(data.accounts).toEqual([
        expect.objectContaining({
          id: 1,
          isServiceOwner: true,
          projectCount: 0,
          projectLimit: 5,
          customProjectLimit: null,
        }),
        expect.objectContaining({ id: 2, isServiceOwner: true }),
        {
          id: 3,
          tgUsername: 'anna_manager',
          name: null,
          status: 'APPROVED',
          isServiceOwner: false,
          projectCount: 2,
          projectLimit: 7,
          customProjectLimit: 7,
          lastLoginAt: null,
        },
        expect.objectContaining({
          id: 6,
          status: 'BLOCKED',
          lastLoginAt: '2026-11-12T18:20:00.000Z',
        }),
        expect.objectContaining({ id: 7, tgUsername: 'sergey_k', status: 'APPROVED' }),
      ]);
    });

    it('should answer 500 and report when the database fails', async () => {
      const failure = new Error('db down');
      vi.mocked(accountRepository.findApplications).mockRejectedValueOnce(failure);

      const response = await call('GET', '/api/admin/service/accounts', SERVICE_OWNER.id);

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(failure, { action: 'listServiceAccounts' });
    });
  });

  describe('POST /api/admin/service/accounts/:id/:action', () => {
    it.each([
      ['approve', 4, 'PENDING', 'APPROVED', 'approved'],
      ['reject', 4, 'PENDING', 'BLOCKED', 'rejected'],
      ['block', 3, 'APPROVED', 'BLOCKED', 'blocked'],
      ['unblock', 6, 'BLOCKED', 'APPROVED', 'unblocked'],
    ] as const)('should %s and tell the person', async (action, id, from, to, decision) => {
      const response = await call('POST', `/api/admin/service/accounts/${String(id)}/${action}`, 1);

      expect(response.json()).toEqual({
        success: true,
        data: { accountId: id, status: to, notified: true },
      });
      expect(store.accounts.get(id)?.status).toBe(to);
      expect(accountRepository.changeStatus).toHaveBeenCalledWith(id, from, to);
      expect(sendMessage).toHaveBeenCalledWith(
        Number(store.accounts.get(id)?.tgUserId),
        messages.serviceBot[decision],
        undefined,
        expect.anything()
      );
      expect(logger.info).toHaveBeenCalledWith(
        { actorAccountId: 1, accountId: id, from, to },
        'Account access changed'
      );
    });

    it('should let only the first of two simultaneous decisions through', async () => {
      const [first, second] = await Promise.all([
        call('POST', '/api/admin/service/accounts/4/approve', SERVICE_OWNER.id),
        call('POST', '/api/admin/service/accounts/4/reject', SECOND_OWNER.id),
      ]);

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(409);
      expect(errorCode(second)).toBe('ACCOUNT_STATE_CHANGED');
      expect(store.accounts.get(4)?.status).toBe('APPROVED');
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it('should refuse a decision that does not fit the current status', async () => {
      const response = await call(
        'POST',
        '/api/admin/service/accounts/3/approve',
        SERVICE_OWNER.id
      );

      expect(response.statusCode).toBe(409);
      expect(errorCode(response)).toBe('ACCOUNT_STATE_CHANGED');
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it.each(['block', 'reject'])('should not %s a service owner', async (action) => {
      store.accounts.set(2, {
        ...SECOND_OWNER,
        status: action === 'reject' ? 'PENDING' : 'APPROVED',
      });

      const response = await call('POST', `/api/admin/service/accounts/2/${action}`, 1);

      expect(response.statusCode).toBe(409);
      expect(errorCode(response)).toBe('SERVICE_OWNER_PROTECTED');
      expect(accountRepository.changeStatus).not.toHaveBeenCalled();
    });

    it.each(['abc', '0', '1.5', '-3', '99999999999', '999'])(
      'should answer 404 for account "%s"',
      async (id) => {
        const response = await call('POST', `/api/admin/service/accounts/${id}/block`, 1);

        expect(response.statusCode).toBe(404);
        expect(errorCode(response)).toBe('NOT_FOUND');
      }
    );

    it('should answer 404 for an unknown action', async () => {
      const response = await call('POST', '/api/admin/service/accounts/3/delete', 1);

      expect(response.statusCode).toBe(404);
      expect(accountRepository.changeStatus).not.toHaveBeenCalled();
    });

    it('should keep the decision when the person never opened the bot', async () => {
      sendMessage.mockRejectedValue(
        new GrammyError(
          'Forbidden',
          { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation" },
          'sendMessage',
          {}
        )
      );

      const response = await call('POST', '/api/admin/service/accounts/4/approve', 1);

      expect(response.json()).toEqual({
        success: true,
        data: { accountId: 4, status: 'APPROVED', notified: false },
      });
      expect(store.accounts.get(4)?.status).toBe('APPROVED');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 4, code: 403 }),
        'Service bot message not delivered'
      );
    });

    it('should keep the decision when the service bot is not running', async () => {
      vi.mocked(getServiceBot).mockReturnValue(null);

      const response = await call('POST', '/api/admin/service/accounts/3/block', 1);

      expect(response.json<{ data: { notified: boolean } }>().data.notified).toBe(false);
      expect(store.accounts.get(3)?.status).toBe('BLOCKED');
      expect(logger.warn).toHaveBeenCalledWith(
        { accountId: 3 },
        'Service bot message not sent: bot is not running'
      );
    });

    it('should not message an invited account that never signed in', async () => {
      const response = await call('POST', '/api/admin/service/accounts/7/block', 1);

      expect(response.json<{ data: { notified: boolean } }>().data.notified).toBe(false);
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('should end the live session of a blocked account on its next request', async () => {
      expect((await call('GET', '/api/admin/me', OWNER.id)).statusCode).toBe(200);

      await call('POST', '/api/admin/service/accounts/3/block', SERVICE_OWNER.id);
      const response = await call('GET', '/api/admin/me', OWNER.id);

      expect(response.statusCode).toBe(401);
      expect(response.headers['set-cookie']).toContain(
        'admin_session=; Path=/api/admin; Max-Age=0'
      );
    });
  });

  describe('PATCH /api/admin/service/accounts/:id', () => {
    function setLimit(id: string, body: unknown) {
      return call('PATCH', `/api/admin/service/accounts/${id}`, SERVICE_OWNER.id, body);
    }

    it('should set an own project limit and log the change', async () => {
      const response = await setLimit('3', { projectLimit: 12 });

      expect(response.json()).toEqual({
        success: true,
        data: { accountId: 3, projectLimit: 12, customProjectLimit: 12 },
      });
      expect(store.accounts.get(3)?.projectLimit).toBe(12);
      expect(logger.info).toHaveBeenCalledWith(
        { actorAccountId: 1, accountId: 3, from: 7, to: 12 },
        'Account project limit changed'
      );
    });

    it('should return the account to the common limit on null', async () => {
      const response = await setLimit('3', { projectLimit: null });

      expect(response.json()).toEqual({
        success: true,
        data: { accountId: 3, projectLimit: 5, customProjectLimit: null },
      });
      expect(accountRepository.updateProjectLimit).toHaveBeenCalledWith(3, null);
    });

    it('should accept a limit below the projects already created and keep them', async () => {
      const response = await setLimit('3', { projectLimit: 0 });

      expect(response.statusCode).toBe(200);
      expect(store.accounts.get(3)?.projectLimit).toBe(0);
      expect(store.projectCounts.get(3)).toBe(2);
    });

    it('should accept the largest limit', async () => {
      expect((await setLimit('3', { projectLimit: 100 })).statusCode).toBe(200);
    });

    it.each([
      [{}],
      [{ projectLimit: -1 }],
      [{ projectLimit: 101 }],
      [{ projectLimit: 2.5 }],
      [{ projectLimit: '10' }],
      [{ projectLimit: true }],
      [{ projectLimit: Number.MAX_SAFE_INTEGER }],
    ])('should refuse %o', async (body) => {
      const response = await setLimit('3', body);

      expect(response.statusCode).toBe(400);
      expect(errorCode(response)).toBe('INVALID_PROJECT_LIMIT');
      expect(accountRepository.updateProjectLimit).not.toHaveBeenCalled();
    });

    it.each(['abc', '0', '999'])('should answer 404 for account "%s"', async (id) => {
      const response = await setLimit(id, { projectLimit: 10 });

      expect(response.statusCode).toBe(404);
      expect(errorCode(response)).toBe('NOT_FOUND');
    });

    it('should answer 404 when the account disappears before the change', async () => {
      vi.mocked(accountRepository.updateProjectLimit).mockResolvedValueOnce(false);

      const response = await setLimit('3', { projectLimit: 10 });

      expect(response.statusCode).toBe(404);
      expect(logger.info).not.toHaveBeenCalledWith(
        expect.anything(),
        'Account project limit changed'
      );
    });

    it('should answer 500 and report when the database fails', async () => {
      const failure = new Error('db down');
      vi.mocked(accountRepository.updateProjectLimit).mockRejectedValueOnce(failure);

      const response = await setLimit('3', { projectLimit: 10 });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(failure, { action: 'setAccountProjectLimit' });
    });
  });

  describe('POST /api/admin/service/invitations', () => {
    function invite(username: unknown) {
      return call('POST', '/api/admin/service/invitations', SERVICE_OWNER.id, { username });
    }

    it('should create an approved account without a number for a new username', async () => {
      const response = await invite(' @New_Person ');

      expect(response.json()).toEqual({ success: true, data: { accountId: 8 } });
      expect(accountRepository.create).toHaveBeenCalledWith({
        tgUsername: 'new_person',
        status: 'APPROVED',
      });
      expect(logger.info).toHaveBeenCalledWith(
        { actorAccountId: 1, accountId: 8, from: null, to: 'APPROVED' },
        'Account invited'
      );
    });

    it.each(['abcd', '1abcde', 'a'.repeat(33), 'bad-name', 'имя_по_русски', '', 42])(
      'should refuse the username %s',
      async (username) => {
        const response = await invite(username);

        expect(response.statusCode).toBe(400);
        expect(errorCode(response)).toBe('INVALID_USERNAME');
        expect(accountRepository.create).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['olga_kuhni', 4, 'PENDING'],
      ['anna_manager', 3, 'APPROVED'],
      ['user_6', 6, 'BLOCKED'],
    ] as const)(
      'should not let the invitation of %s decide on an account that signed in',
      async (username, accountId, accountStatus) => {
        const response = await invite(username);

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
          success: false,
          error: {
            code: 'USERNAME_HAS_ACCOUNT',
            message: expect.any(String) as string,
            accountId,
            accountStatus,
          },
        });
        expect(store.accounts.get(accountId)?.status).toBe(accountStatus);
        expect(accountRepository.changeStatus).not.toHaveBeenCalled();
        expect(accountRepository.create).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
      }
    );

    it('should refuse a repeated invitation of a username that is invited already', async () => {
      const response = await invite('Sergey_K');

      expect(response.statusCode).toBe(409);
      expect(response.json<{ error: { code: string; accountId: number } }>().error).toMatchObject({
        code: 'ALREADY_INVITED',
        accountId: 7,
      });
      expect(accountRepository.create).not.toHaveBeenCalled();
    });

    it('should send to "restore access" when the invitation itself is blocked', async () => {
      store.accounts.set(7, { ...INVITED, status: 'BLOCKED' });

      const response = await invite('sergey_k');

      expect(response.statusCode).toBe(409);
      expect(response.json<{ error: { code: string; accountId: number } }>().error).toMatchObject({
        code: 'ACCOUNT_BLOCKED',
        accountId: 7,
      });
      expect(accountRepository.create).not.toHaveBeenCalled();
    });

    it('should point at the latest account when the username moved between people', async () => {
      store.accounts.set(9, account({ id: 9, tgUsername: 'shared_name', status: 'BLOCKED' }));
      store.accounts.set(
        10,
        account({
          id: 10,
          tgUsername: 'shared_name',
          status: 'PENDING',
          updatedAt: new Date('2026-12-05T00:00:00Z'),
        })
      );

      const response = await invite('shared_name');

      expect(response.json<{ error: { accountId: number } }>().error.accountId).toBe(10);
      expect(store.accounts.get(10)?.status).toBe('PENDING');
    });
  });

  describe('POST /api/admin/application', () => {
    function apply(asAccount: number | null, body: unknown) {
      return call('POST', '/api/admin/application', asAccount, body);
    }

    it('should save the first application and tell every service owner', async () => {
      const response = await apply(NEWCOMER.id, { site: '  mebel-dom.example ', note: 'Мебель' });

      expect(response.json()).toEqual({
        success: true,
        data: { requestSite: 'mebel-dom.example', requestNote: 'Мебель' },
      });
      expect(store.accounts.get(5)?.requestSite).toBe('mebel-dom.example');
      expect(sendMessage).toHaveBeenCalledTimes(2);
      const [chatId, text, options] = sendMessage.mock.calls[0] ?? [];
      expect(chatId).toBe(111);
      expect(text).toContain('Кто: @user_5');
      expect(text).toContain('Сайт: mebel-dom.example');
      expect(text).toContain('О себе: Мебель');
      expect(options).toBeUndefined();
      expect(sendMessage.mock.calls[1]?.[0]).toBe(222);
    });

    it('should overwrite a repeated application without new messages to the owners', async () => {
      await apply(NEWCOMER.id, { site: 'first.example' });
      sendMessage.mockClear();

      const response = await apply(NEWCOMER.id, { site: 'second.example', note: '  ' });

      expect(response.statusCode).toBe(200);
      expect(store.accounts.get(5)).toMatchObject({
        requestSite: 'second.example',
        requestNote: null,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('should accept the application even when the owners cannot be told', async () => {
      vi.mocked(getServiceBot).mockReturnValue(null);

      const response = await apply(NEWCOMER.id, { site: 'mebel-dom.example' });

      expect(response.statusCode).toBe(200);
      expect(store.accounts.get(5)?.requestSite).toBe('mebel-dom.example');
    });

    it('should refuse an account that is not waiting for access', async () => {
      const response = await apply(OWNER.id, { site: 'mebel-dom.example' });

      expect(response.statusCode).toBe(409);
      expect(errorCode(response)).toBe('ACCOUNT_NOT_PENDING');
    });

    it.each([
      [{}, 'INVALID_SITE'],
      [{ site: ' ab ' }, 'INVALID_SITE'],
      [{ site: 'a'.repeat(201) }, 'INVALID_SITE'],
      [{ site: 'evil\u0007.example' }, 'INVALID_SITE'],
      [{ site: 42 }, 'INVALID_SITE'],
      [{ site: 'ok.example', note: 'x'.repeat(501) }, 'INVALID_NOTE'],
      [{ site: 'ok.example', note: 5 }, 'INVALID_NOTE'],
      [{ site: 'ok.example', note: 'bad\u0000' }, 'INVALID_NOTE'],
    ])('should refuse %o', async (body, code) => {
      const response = await apply(NEWCOMER.id, body);

      expect(response.statusCode).toBe(400);
      expect(errorCode(response)).toBe(code);
      expect(accountRepository.saveApplication).not.toHaveBeenCalled();
    });

    const HIDDEN_CHARS = [
      'U+0007',
      'U+00AD',
      'U+200B',
      'U+200E',
      'U+202E',
      'U+2066',
      'U+FEFF',
      'U+2028',
      'U+2029',
    ];
    const charOf = (code: string) => String.fromCodePoint(Number.parseInt(code.slice(2), 16));

    it.each(HIDDEN_CHARS)('should refuse %s inside the site', async (code) => {
      const response = await apply(NEWCOMER.id, { site: `ab${charOf(code)}cd.example` });

      expect(errorCode(response)).toBe('INVALID_SITE');
      expect(accountRepository.saveApplication).not.toHaveBeenCalled();
    });

    it.each(HIDDEN_CHARS)('should refuse %s inside the note', async (code) => {
      const response = await apply(NEWCOMER.id, {
        site: 'ok.example',
        note: `Кухни\nна${charOf(code)}заказ`,
      });

      expect(errorCode(response)).toBe('INVALID_NOTE');
      expect(accountRepository.saveApplication).not.toHaveBeenCalled();
    });

    it('should keep line breaks in the note', async () => {
      await apply(NEWCOMER.id, { site: 'ok.example', note: 'Строка один\nСтрока два' });

      expect(store.accounts.get(5)?.requestNote).toBe('Строка один\nСтрока два');
    });

    it('should refuse without a session', async () => {
      expect((await apply(null, { site: 'ok.example' })).statusCode).toBe(401);
    });

    it('should show the submitted site and note in /api/admin/me', async () => {
      await apply(NEWCOMER.id, { site: 'mebel-dom.example', note: 'Мебель' });

      const response = await call('GET', '/api/admin/me', NEWCOMER.id);

      expect(response.json<{ data: { account: unknown } }>().data.account).toMatchObject({
        requestSite: 'mebel-dom.example',
        requestNote: 'Мебель',
      });
    });
  });
});
