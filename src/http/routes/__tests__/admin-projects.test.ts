import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project } from '../../../generated/prisma/client.js';
import type { ProjectWithLinks } from '../../../db/repositories/project.repository.js';

const { env } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
    WIDGET_DOMAIN: undefined as string | undefined,
  },
}));

vi.mock('../../../config/env.js', () => ({ env }));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../services/admin-session.service.js', () => ({
  ADMIN_SESSION_TTL_SECONDS: 60,
  touchAdminSession: vi.fn(),
  deleteAdminSession: vi.fn(),
}));
vi.mock('../../../db/repositories/account.repository.js', () => ({
  normalizeTgUsername: (name: string) => name.toLowerCase(),
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    findById: vi.fn(),
    findWithLinksByAccountId: vi.fn(),
    findWithLinksById: vi.fn(),
    createWithinLimit: vi.fn(),
    deleteWithTickets: vi.fn(),
    updateSite: vi.fn(),
    updateWizardSteps: vi.fn(),
  },
}));
vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../../../services/wizard-group.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/wizard-group.service.js')>()),
  issueGroupCode: vi.fn(),
}));
vi.mock('../../../services/wizard-bot.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/wizard-bot.service.js')>()),
  saveWizardBot: vi.fn(),
}));
vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  stopProjectBot: vi.fn(),
}));
vi.mock('../../../services/bot-info.service.js', () => ({ forgetProjectBotInfo: vi.fn() }));
vi.mock('../../utils/widget-project.js', () => ({ forgetWidgetProject: vi.fn() }));
vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { countOpenByProject: vi.fn() },
}));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../../services/widget-presence.service.js', () => ({
  getWidgetPresence: vi.fn(),
  getForeignWidgetHost: vi.fn(),
}));
vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: { findFirstWebVisitorDelivery: vi.fn() },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { telegramConnectionRepository } from '../../../db/repositories/telegram-connection.repository.js';
import { saveWizardBot } from '../../../services/wizard-bot.service.js';
import { issueGroupCode } from '../../../services/wizard-group.service.js';
import {
  getForeignWidgetHost,
  getWidgetPresence,
} from '../../../services/widget-presence.service.js';
import { messageRepository } from '../../../db/repositories/message.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import { stopProjectBot } from '../../../bot/bot-registry.js';
import { forgetProjectBotInfo } from '../../../services/bot-info.service.js';
import { forgetWidgetProject } from '../../utils/widget-project.js';
import { captureError } from '../../../config/sentry.js';
import { logger } from '../../../utils/logger.js';

/** сервер-для-1с.рф в хранимом виде */
const CYRILLIC = 'xn----1-eddldb4czbcgk3p.xn--p1ai';

function account(overrides: Partial<Account>): Account {
  return {
    id: 4,
    tgUserId: 555n,
    tgUsername: 'owner_name',
    name: 'Иван',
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

function project(overrides: Partial<Project>): Project {
  return {
    id: 10,
    accountId: 4,
    name: 'Мебель Дом',
    publicKey: 'pk_00000000000000000000000000000000',
    timezone: null,
    allowAnyOrigin: false,
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    escalationTgUserId: null,
    widgetSettings: null,
    texts: null,
    wizardSteps: null,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    ...overrides,
  };
}

function withLinks(
  overrides: Partial<Project>,
  links: Partial<Pick<ProjectWithLinks, 'domains' | 'telegramConnection'>> = {}
): ProjectWithLinks {
  return { ...project(overrides), domains: [], telegramConnection: null, ...links };
}

/** Аккаунты по номеру; cookie сессии — 'tok-<номер>' */
let accounts: Map<number, Account>;

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

describe('admin-projects', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.WIDGET_DOMAIN = undefined;
    accounts = new Map([
      [4, account({})],
      [5, account({ id: 5, tgUserId: 777n, status: 'PENDING' })],
      [6, account({ id: 6, tgUserId: 111n, status: 'APPROVED' })],
    ]);
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(Number(token.replace('tok-', '')))
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(accounts.get(id) ?? null)
    );
    vi.mocked(userRepository.countOpenByProject).mockResolvedValue(new Map());
    vi.mocked(getForeignWidgetHost).mockResolvedValue(null);
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /api/admin/projects', () => {
    it('should list the account projects with domain, connection, open tickets and limit', async () => {
      vi.mocked(projectRepository.findWithLinksByAccountId).mockResolvedValue([
        withLinks(
          { id: 10 },
          {
            domains: [{ domain: 'mebel-dom.example' }],
            telegramConnection: { status: 'ACTIVE', groupId: -100n, botUsername: 'mebel_bot' },
          }
        ),
        withLinks(
          { id: 11, name: 'Кухни' },
          {
            telegramConnection: { status: 'GROUP_LOST', groupId: null, botUsername: 'kuhni_bot' },
          }
        ),
        withLinks({ id: 12, name: 'Матрасы' }),
      ]);
      vi.mocked(userRepository.countOpenByProject).mockResolvedValue(new Map([[10, 3]]));

      const response = await app.inject({ url: '/api/admin/projects', headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.findWithLinksByAccountId).toHaveBeenCalledWith(4);
      expect(userRepository.countOpenByProject).toHaveBeenCalledTimes(1);
      expect(userRepository.countOpenByProject).toHaveBeenCalledWith([10, 11, 12]);
      expect(response.json()).toEqual({
        success: true,
        data: {
          projects: [
            {
              id: 10,
              name: 'Мебель Дом',
              domain: 'mebel-dom.example',
              connection: { status: 'ACTIVE', hasGroup: true, botUsername: 'mebel_bot' },
              openTickets: 3,
              deletable: true,
            },
            {
              id: 11,
              name: 'Кухни',
              domain: null,
              connection: { status: 'GROUP_LOST', hasGroup: false, botUsername: 'kuhni_bot' },
              openTickets: 0,
              deletable: true,
            },
            {
              id: 12,
              name: 'Матрасы',
              domain: null,
              connection: null,
              openTickets: 0,
              deletable: true,
            },
          ],
          limit: { used: 3, max: 5 },
        },
      });
    });

    it('should mark the first project as not deletable', async () => {
      vi.mocked(projectRepository.findWithLinksByAccountId).mockResolvedValue([
        withLinks({ id: 1, name: 'Первый' }),
        withLinks({ id: 10 }),
      ]);

      const response = await app.inject({ url: '/api/admin/projects', headers: cookieOf(4) });

      expect(response.json()).toMatchObject({
        data: {
          projects: [
            { id: 1, deletable: false },
            { id: 10, deletable: true },
          ],
        },
      });
    });

    it('should take the account own project limit when it is set', async () => {
      accounts.set(4, account({ projectLimit: 12 }));
      vi.mocked(projectRepository.findWithLinksByAccountId).mockResolvedValue([]);

      const response = await app.inject({ url: '/api/admin/projects', headers: cookieOf(4) });

      expect(response.json()).toEqual({
        success: true,
        data: { projects: [], limit: { used: 0, max: 12 } },
      });
    });

    it('should show the service owner only own projects', async () => {
      vi.mocked(projectRepository.findWithLinksByAccountId).mockResolvedValue([]);

      await app.inject({ url: '/api/admin/projects', headers: cookieOf(6) });

      expect(projectRepository.findWithLinksByAccountId).toHaveBeenCalledWith(6);
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: '/api/admin/projects' });

      expect(response.statusCode).toBe(401);
      expect(projectRepository.findWithLinksByAccountId).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when the database fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.findWithLinksByAccountId).mockRejectedValue(error);

      const response = await app.inject({ url: '/api/admin/projects', headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'listAdminProjects',
        accountId: 4,
      });
    });
  });

  describe('not admitted account (PENDING)', () => {
    it.each([
      ['GET', '/api/admin/projects'],
      ['POST', '/api/admin/projects'],
      ['GET', '/api/admin/projects/10'],
      ['DELETE', '/api/admin/projects/10'],
    ] as const)('should answer 403 on %s %s', async (method, url) => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ accountId: 5 }));

      const response = await app.inject({
        method,
        url,
        headers: cookieOf(5),
        ...(method === 'POST' ? { payload: { name: 'Сайт' } } : {}),
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'ACCOUNT_NOT_APPROVED' } });
      expect(projectRepository.createWithinLimit).not.toHaveBeenCalled();
      expect(projectRepository.findWithLinksByAccountId).not.toHaveBeenCalled();
      expect(projectRepository.findWithLinksById).not.toHaveBeenCalled();
      expect(projectRepository.deleteWithTickets).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/admin/projects', () => {
    /** Тело запроса; домены, если не заданы, — один верный */
    function create(payload: Record<string, unknown>) {
      return app.inject({
        method: 'POST',
        url: '/api/admin/projects',
        headers: cookieOf(4),
        payload: { domains: ['site.example'], ...payload },
      });
    }

    it('should create a project with the trimmed name, cyrillic domains and the site step done', async () => {
      vi.mocked(projectRepository.createWithinLimit).mockResolvedValue(
        project({ id: 20, name: 'Новый сайт' })
      );

      const response = await create({
        name: '  Новый сайт  ',
        domains: ['https://Сервер-для-1с.рф/', CYRILLIC, ' www.site.example '],
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({
        success: true,
        data: {
          id: 20,
          name: 'Новый сайт',
          domain: 'сервер-для-1с.рф',
          connection: null,
          openTickets: 0,
          deletable: true,
        },
      });
      expect(projectRepository.createWithinLimit).toHaveBeenCalledWith(
        {
          accountId: 4,
          name: 'Новый сайт',
          domains: [CYRILLIC, 'www.site.example'],
          wizardSteps: { site: expect.any(String) as string },
        },
        expect.any(Function)
      );
      expect(logger.info).toHaveBeenCalledWith(
        { accountId: 4, projectId: 20, domains: 2 },
        'Project created'
      );
    });

    it('should give the only cyrillic domain back in cyrillic', async () => {
      vi.mocked(projectRepository.createWithinLimit).mockResolvedValue(project({ id: 20 }));

      const response = await create({ name: 'Сайт', domains: ['сервер-для-1с.рф'] });

      expect(response.json()).toMatchObject({ data: { domain: 'сервер-для-1с.рф' } });
    });

    it.each([
      ['no domains', { domains: undefined }],
      ['an empty list', { domains: [] }],
      ['words with spaces', { domains: ['мебель дом сайт'] }],
      ['no dot', { domains: ['localhost'] }],
      ['an IP address', { domains: ['192.168.0.1'] }],
      ['one bad among good', { domains: ['site.example', 'мебель дом'] }],
      ['not a list', { domains: 'site.example' }],
    ])('should answer 400 INVALID_DOMAIN for %s', async (_case, payload) => {
      const response = await create({ name: 'Сайт', ...payload });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'INVALID_DOMAIN' } });
      expect(projectRepository.createWithinLimit).not.toHaveBeenCalled();
    });

    it('should pass the limit rule that reads the locked account row', async () => {
      vi.mocked(projectRepository.createWithinLimit).mockResolvedValue(project({ id: 20 }));

      await create({ name: 'Сайт' });

      const limitOf = vi.mocked(projectRepository.createWithinLimit).mock.calls[0]?.[1];
      expect(limitOf?.({ projectLimit: null })).toBe(5);
      expect(limitOf?.({ projectLimit: 8 })).toBe(8);
    });

    it('should answer 409 PROJECT_LIMIT_REACHED when the limit is reached', async () => {
      vi.mocked(projectRepository.createWithinLimit).mockResolvedValue(null);

      const response = await create({ name: 'Шестой' });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'PROJECT_LIMIT_REACHED', message: 'Project limit reached' },
      });
    });

    it.each([
      ['no name', {}],
      ['empty', { name: '' }],
      ['only spaces', { name: '   ' }],
      ['too long', { name: 'я'.repeat(101) }],
      ['control character', { name: 'Сайт\u0007' }],
      ['line break inside', { name: 'Сай\nт' }],
      ['zero width space (Cf)', { name: 'Сай\u200Bт' }],
      ['right-to-left override (Cf)', { name: '\u202EСайт' }],
      ['soft hyphen (Cf)', { name: 'Сай\u00ADт' }],
      ['line separator (Zl)', { name: 'Сай\u2028т' }],
      ['paragraph separator (Zp)', { name: 'Сай\u2029т' }],
      ['not a string', { name: 42 }],
    ])('should answer 400 INVALID_NAME for %s', async (_case, payload) => {
      const response = await create(payload);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'INVALID_NAME' } });
      expect(projectRepository.createWithinLimit).not.toHaveBeenCalled();
    });

    it('should accept a name of exactly 100 characters, counting emoji as one', async () => {
      vi.mocked(projectRepository.createWithinLimit).mockResolvedValue(project({ id: 21 }));
      const name = '🛋'.repeat(100);

      const response = await create({ name });

      expect(response.statusCode).toBe(201);
    });

    it('should answer 500 and report when creation fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.createWithinLimit).mockRejectedValue(error);

      const response = await create({ name: 'Сайт' });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'createAdminProject',
        accountId: 4,
      });
    });
  });

  describe('GET /api/admin/projects/:projectId', () => {
    it('should give the own project in the list form', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectRepository.findWithLinksById).mockResolvedValue(
        withLinks({ id: 10 }, { domains: [{ domain: 'mebel-dom.example' }] })
      );
      vi.mocked(userRepository.countOpenByProject).mockResolvedValue(new Map([[10, 2]]));

      const response = await app.inject({ url: '/api/admin/projects/10', headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          id: 10,
          name: 'Мебель Дом',
          domain: 'mebel-dom.example',
          connection: null,
          openTickets: 2,
          deletable: true,
        },
      });
    });

    it('should answer 404 when the project vanished between the check and the read', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectRepository.findWithLinksById).mockResolvedValue(null);

      const response = await app.inject({ url: '/api/admin/projects/10', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    });

    it('should answer 500 and report when reading the project fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectRepository.findWithLinksById).mockRejectedValue(error);

      const response = await app.inject({ url: '/api/admin/projects/10', headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'getAdminProject',
        projectId: 10,
      });
    });
  });

  describe('DELETE /api/admin/projects/:projectId', () => {
    const KEY = 'pk_' + 'a'.repeat(32);

    function remove(payload: unknown, projectId = 10) {
      return app.inject({
        method: 'DELETE',
        url: `/api/admin/projects/${String(projectId)}`,
        headers: cookieOf(4),
        payload: payload as Record<string, unknown>,
      });
    }

    beforeEach(() => {
      vi.mocked(projectRepository.findById).mockImplementation((id) =>
        Promise.resolve(project({ id, publicKey: KEY }))
      );
      vi.mocked(projectRepository.deleteWithTickets).mockResolvedValue(3);
    });

    it('should stop the bot, delete the project, forget its caches and log the count', async () => {
      const order: string[] = [];
      vi.mocked(stopProjectBot).mockImplementation(() => {
        order.push('stop bot');
        return Promise.resolve();
      });
      vi.mocked(projectRepository.deleteWithTickets).mockImplementation(() => {
        order.push('delete');
        return Promise.resolve(3);
      });
      vi.mocked(forgetProjectBotInfo).mockImplementation(() => {
        order.push('forget bot info');
      });
      vi.mocked(forgetWidgetProject).mockImplementation(() => {
        order.push('forget key');
      });

      const response = await remove({ confirmName: '  Мебель Дом ' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true, data: { id: 10 } });
      expect(order).toEqual(['stop bot', 'delete', 'forget bot info', 'forget key']);
      expect(stopProjectBot).toHaveBeenCalledWith(10);
      expect(projectRepository.deleteWithTickets).toHaveBeenCalledWith(10);
      expect(forgetProjectBotInfo).toHaveBeenCalledWith(10);
      expect(forgetWidgetProject).toHaveBeenCalledWith(KEY, 10);
      expect(logger.info).toHaveBeenCalledWith(
        { accountId: 4, projectId: 10, users: 3 },
        'Project deleted'
      );
    });

    it.each([
      ['another name', { confirmName: 'Кухни' }],
      ['a name in another case', { confirmName: 'мебель дом' }],
      ['no name', {}],
      ['an empty name', { confirmName: '' }],
      ['not a string', { confirmName: 42 }],
      ['no body', undefined],
    ])('should answer 400 CONFIRM_NAME_MISMATCH for %s and touch nothing', async (_c, payload) => {
      const response = await remove(payload);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'CONFIRM_NAME_MISMATCH' } });
      expect(stopProjectBot).not.toHaveBeenCalled();
      expect(projectRepository.deleteWithTickets).not.toHaveBeenCalled();
    });

    it('should answer 409 PROJECT_PROTECTED for project 1 and touch nothing', async () => {
      const response = await remove({ confirmName: 'Мебель Дом' }, 1);

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'PROJECT_PROTECTED' } });
      expect(stopProjectBot).not.toHaveBeenCalled();
      expect(projectRepository.deleteWithTickets).not.toHaveBeenCalled();
    });

    it('should answer 404 when the project vanished meanwhile', async () => {
      vi.mocked(projectRepository.deleteWithTickets).mockResolvedValue(null);

      const response = await remove({ confirmName: 'Мебель Дом' });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    });

    it('should answer 500 and report when the database fails after the bot stopped', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.deleteWithTickets).mockRejectedValue(error);

      const response = await remove({ confirmName: 'Мебель Дом' });

      expect(response.statusCode).toBe(500);
      expect(stopProjectBot).toHaveBeenCalledWith(10);
      expect(forgetWidgetProject).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'deleteAdminProject',
        accountId: 4,
        projectId: 10,
      });
    });
  });

  describe('GET /api/admin/projects/:projectId/wizard', () => {
    it('should reject a foreign project on the group step', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10, accountId: 5 }));
      const response = await app.inject({
        url: '/api/admin/projects/10/wizard/group', headers: cookieOf(4),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    });

    it('should refuse a new group code with 409 when the group is already linked', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10, accountId: 4 }));
      vi.mocked(issueGroupCode).mockResolvedValue('ALREADY_LINKED');
      const response = await app.inject({
        method: 'POST', url: '/api/admin/projects/10/wizard/group/code', headers: cookieOf(4),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'GROUP_ALREADY_LINKED' } });
    });

    it('should give the steps, the step to go on from and the domains in cyrillic', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(
        project({ id: 10, wizardSteps: { site: '2026-12-02T00:00:00.000Z' } })
      );
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([
        {
          id: 'd1',
          projectId: 10,
          domain: CYRILLIC,
          position: 0,
          createdAt: new Date('2026-12-02T00:00:00Z'),
        },
      ]);

      const response = await app.inject({
        url: '/api/admin/projects/10/wizard',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          projectId: 10,
          name: 'Мебель Дом',
          domains: ['сервер-для-1с.рф'],
          steps: { site: true, bot: false, group: false, snippet: false, 'first-message': false },
          current: 'bot',
          bot: null,
        },
      });
    });

    it('should give the saved bot without its token', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([]);
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        botUsername: 'mebel_dom_support_bot',
        botName: 'Поддержка Мебель Дом',
        botTokenEncrypted: 'v1:cipher',
      } as Awaited<ReturnType<typeof telegramConnectionRepository.findByProjectId>>);

      const response = await app.inject({
        url: '/api/admin/projects/10/wizard',
        headers: cookieOf(4),
      });

      expect(response.json()).toMatchObject({
        data: { bot: { username: 'mebel_dom_support_bot', name: 'Поддержка Мебель Дом' } },
      });
      expect(response.body).not.toContain('cipher');
    });

    it('should answer 500 and report when reading the domains fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectDomainRepository.findByProjectId).mockRejectedValue(error);

      const response = await app.inject({
        url: '/api/admin/projects/10/wizard',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, { action: 'getAdminWizard', projectId: 10 });
    });
  });

  describe('PUT /api/admin/projects/:projectId/wizard/site', () => {
    function save(payload: Record<string, unknown>) {
      return app.inject({
        method: 'PUT',
        url: '/api/admin/projects/10/wizard/site',
        headers: cookieOf(4),
        payload,
      });
    }

    beforeEach(() => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
      vi.mocked(projectRepository.updateSite).mockImplementation((id, data) =>
        Promise.resolve(project({ id, name: data.name, wizardSteps: data.wizardSteps }))
      );
    });

    it('should save the name and the exact domains and mark the site step', async () => {
      const response = await save({ name: ' Мебель ', domains: ['сервер-для-1с.рф'] });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateSite).toHaveBeenCalledWith(10, {
        name: 'Мебель',
        domains: [CYRILLIC],
        wizardSteps: { site: expect.any(String) as string },
      });
      expect(response.json()).toMatchObject({
        data: { name: 'Мебель', domains: ['сервер-для-1с.рф'], current: 'bot' },
      });
    });

    it.each([
      ['INVALID_NAME', { name: '', domains: ['site.example'] }],
      ['INVALID_DOMAIN', { name: 'Сайт', domains: ['мебель дом сайт'] }],
    ])('should answer 400 %s and save nothing', async (code, payload) => {
      const response = await save(payload);

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code } });
      expect(projectRepository.updateSite).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when saving fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.updateSite).mockRejectedValue(error);

      const response = await save({ name: 'Сайт', domains: ['site.example'] });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'saveAdminWizardSite',
        projectId: 10,
      });
    });
  });

  describe('PUT /api/admin/projects/:projectId/wizard/bot', () => {
    const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';

    function save(payload: Record<string, unknown>) {
      return app.inject({
        method: 'PUT',
        url: '/api/admin/projects/10/wizard/bot',
        headers: cookieOf(4),
        payload,
      });
    }

    beforeEach(() => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 10 }));
    });

    it('should save the trimmed token and give the wizard with the bot', async () => {
      const view = {
        projectId: 10,
        name: 'Мебель Дом',
        domains: [],
        steps: { site: true, bot: true, group: false, snippet: false, 'first-message': false },
        current: 'group' as const,
        bot: { username: 'mebel_dom_support_bot', name: 'Поддержка' },
      };
      vi.mocked(saveWizardBot).mockResolvedValue(view);

      const response = await save({ token: ` ${TOKEN} ` });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true, data: view });
      expect(saveWizardBot).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }), TOKEN);
    });

    it.each([{ token: 'mebel_dom_support_bot' }, { token: 123 }, {}, { token: `${TOKEN} x` }])(
      'should answer 400 INVALID_TOKEN to %j without asking Telegram',
      async (payload) => {
        const response = await save(payload);

        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
        expect(saveWizardBot).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['TOKEN_REJECTED', 400],
      ['BOT_TAKEN', 409],
      ['TELEGRAM_UNAVAILABLE', 502],
      ['WEBHOOK_FAILED', 502],
    ] as const)('should answer %s with %i and no token in the answer', async (code, status) => {
      vi.mocked(saveWizardBot).mockResolvedValue(code);

      const response = await save({ token: TOKEN });

      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ success: false, error: { code } });
      expect(response.body).not.toContain(TOKEN.split(':')[1]);
    });

    it('should answer 500 and report when saving fails, without the token in the log', async () => {
      const error = new Error('db down');
      vi.mocked(saveWizardBot).mockRejectedValue(error);

      const response = await save({ token: TOKEN });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'saveAdminWizardBot',
        projectId: 10,
      });
      expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(TOKEN);
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(TOKEN);
    });
  });

  describe('GET /api/admin/projects/:projectId/wizard/snippet', () => {
    const KEY = 'pk_7f3a00000000000000000000000000aa';
    const domain = (name: string) => ({
      id: 'd', projectId: 10, domain: name, position: 0, createdAt: new Date(),
    });
    const call = () =>
      app.inject({ url: '/api/admin/projects/10/wizard/snippet', headers: cookieOf(4) });

    it('should return the public key and script url of the project', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ publicKey: KEY }));
      vi.mocked(getWidgetPresence).mockResolvedValue(null);

      const response = await call();

      expect(response.json()).toEqual({
        success: true,
        data: {
          publicKey: KEY,
          scriptUrl: expect.stringMatching(/^https?:\/\/.+\/chat-widget\/chat-widget\.js$/) as string,
          presence: null,
          hostAllowed: false,
          foreign: null,
        },
      });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should build the script url from the widget domain', async () => {
      env.WIDGET_DOMAIN = 'widget.example';
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ publicKey: KEY }));
      vi.mocked(getWidgetPresence).mockResolvedValue(null);

      const response = await call();

      expect(response.json()).toMatchObject({
        data: { scriptUrl: 'https://widget.example/chat-widget/chat-widget.js' },
      });
    });

    it('should mark the snippet step when the widget signal came from a project domain', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(getWidgetPresence).mockResolvedValue({ at: '2026-12-11T07:00:00Z', host: 'www.mebel-dom.example' });
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([domain('mebel-dom.example')]);

      const response = await call();

      expect(response.json()).toMatchObject({ data: { hostAllowed: true } });
      expect(projectRepository.updateWizardSteps).toHaveBeenCalledWith(10, {
        snippet: expect.any(String) as string,
      });
    });

    it('should not mark the snippet step when the signal came from a foreign host', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(getWidgetPresence).mockResolvedValue({ at: '2026-12-11T07:00:00Z', host: 'other.example' });
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([domain('mebel-dom.example')]);

      const response = await call();

      expect(response.json()).toMatchObject({ data: { hostAllowed: false, presence: { host: 'other.example' } } });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should give the foreign host the widget was opened from', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(getWidgetPresence).mockResolvedValue(null);
      vi.mocked(getForeignWidgetHost).mockResolvedValue({ at: '2026-12-11T07:00:00Z', host: 'other.example' });

      const response = await call();

      expect(response.json()).toMatchObject({
        data: { presence: null, hostAllowed: false, foreign: { host: 'other.example' } },
      });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should answer without the foreign host when Redis fails on it', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(getWidgetPresence).mockResolvedValue(null);
      vi.mocked(getForeignWidgetHost).mockRejectedValue(new Error('redis down'));

      const response = await call();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ data: { foreign: null } });
    });

    it('should keep the snippet mark when domains change', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(
        project({ wizardSteps: { snippet: '2026-12-10T00:00:00.000Z' } })
      );
      vi.mocked(getWidgetPresence).mockResolvedValue({ at: '2026-12-11T07:00:00Z', host: 'other.example' });
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([domain('new-site.example')]);

      const response = await call();

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should answer waiting instead of 500 when Redis is down', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(getWidgetPresence).mockRejectedValue(new Error('redis down'));

      const response = await call();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ data: { presence: null, hostAllowed: false } });
    });
  });

  describe('GET /api/admin/projects/:projectId/wizard/first-message', () => {
    const call = () =>
      app.inject({ url: '/api/admin/projects/10/wizard/first-message', headers: cookieOf(4) });

    it('should report waiting for the first visitor message', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(messageRepository.findFirstWebVisitorDelivery).mockResolvedValue(null);

      expect((await call()).json()).toEqual({ success: true, data: { state: 'waiting' } });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should report failed with the reason for the first visitor message', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(messageRepository.findFirstWebVisitorDelivery).mockResolvedValue({
        deliveryStatus: 'FAILED', deliveryError: 'no topic rights',
      });

      expect((await call()).json()).toEqual({
        success: true, data: { state: 'failed', error: 'no topic rights' },
      });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should report delivered and mark the step for the first visitor message', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({}));
      vi.mocked(messageRepository.findFirstWebVisitorDelivery).mockResolvedValue({
        deliveryStatus: 'DELIVERED', deliveryError: null,
      });

      expect((await call()).json()).toEqual({ success: true, data: { state: 'delivered' } });
      expect(projectRepository.updateWizardSteps).toHaveBeenCalledWith(10, {
        'first-message': expect.any(String) as string,
      });
    });
  });

  /**
   * Каждый маршрут проекта (/api/admin/projects/:projectId*). Новый маршрут
   * в области проекта добавляет сюда строку.
   */
  const PROJECT_ROUTES = [
    ['POST', '/telegram/group/code'],
    ['DELETE', '/telegram/group/code'],
    ['GET', '/telegram'],
    ['PUT', '/telegram/token'],
    ['POST', '/telegram/check'],
    ['GET', ''],
    ['DELETE', ''],
    ['GET', '/wizard'],
    ['PUT', '/wizard/site'],
    ['PUT', '/wizard/bot'],
    ['GET', '/wizard/snippet'],
    ['GET', '/wizard/first-message'],
    ['GET', '/site'],
    ['PUT', '/site'],
  ] as const;
  const NOT_FOUND = {
    success: false,
    error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
  };

  describe.each(PROJECT_ROUTES)(
    'project owner check on %s /api/admin/projects/:projectId%s',
    (method, tail) => {
      function call(projectId: string, accountId = 4) {
        return app.inject({
          method,
          url: `/api/admin/projects/${projectId}${tail}`,
          headers: cookieOf(accountId),
        });
      }

      it('should answer 404 for a project of another account', async () => {
        vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 30, accountId: 99 }));

        const response = await call('30');

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(NOT_FOUND);
        expect(projectRepository.findWithLinksById).not.toHaveBeenCalled();
        expect(projectRepository.deleteWithTickets).not.toHaveBeenCalled();
        expect(projectDomainRepository.findByProjectId).not.toHaveBeenCalled();
        expect(projectRepository.updateSite).not.toHaveBeenCalled();
      });

      it('should answer the same 404 to the service owner for a foreign project', async () => {
        vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 30, accountId: 4 }));

        const response = await call('30', 6);

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(NOT_FOUND);
      });

      it('should answer the same 404 for a project that does not exist', async () => {
        vi.mocked(projectRepository.findById).mockResolvedValue(null);

        const response = await call('31');

        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual(NOT_FOUND);
      });

      it.each(['abc', '0', '01', '-1', '1.5', '1e3', '2147483648', '99999999999999999999'])(
        'should answer the same 404 for project id %s without asking the database',
        async (projectId) => {
          const response = await call(projectId);

          expect(response.statusCode).toBe(404);
          expect(response.json()).toEqual(NOT_FOUND);
          expect(projectRepository.findById).not.toHaveBeenCalled();
        }
      );

      it('should answer 401 without a session before looking at the project', async () => {
        const response = await app.inject({ method, url: `/api/admin/projects/10${tail}` });

        expect(response.statusCode).toBe(401);
        expect(projectRepository.findById).not.toHaveBeenCalled();
      });

      it('should answer 500 and report when the owner check fails', async () => {
        const error = new Error('db down');
        vi.mocked(projectRepository.findById).mockRejectedValue(error);

        const response = await call('10');

        expect(response.statusCode).toBe(500);
        expect(captureError).toHaveBeenCalledWith(error, {
          action: 'checkAdminProject',
          accountId: 4,
          projectId: 10,
        });
      });
    }
  );
});
