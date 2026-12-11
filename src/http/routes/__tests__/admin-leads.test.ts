import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project, User } from '../../../generated/prisma/client.js';
import type { LeadRow } from '../../../db/repositories/user.repository.js';

const { env } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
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
    updateWidgetSettings: vi.fn(),
  },
}));
vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  stopProjectBot: vi.fn(),
}));
vi.mock('../../../services/bot-info.service.js', () => ({
  forgetProjectBotInfo: vi.fn(),
  getBotInfo: vi.fn(),
  botAvatarUrl: (key?: string) =>
    key ? `/api/chat/bot-avatar?key=${key}` : '/api/chat/bot-avatar',
}));
vi.mock('../../utils/widget-project.js', () => ({ forgetWidgetProject: vi.fn() }));
vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: {
    countOpenByProject: vi.fn(),
    findLeadPage: vi.fn(),
    findLeadsForExport: vi.fn(),
    setLeadHandled: vi.fn(),
  },
}));
vi.mock('../../../services/project-settings.service.js', () => ({
  getProjectSettings: vi.fn(),
}));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import { getProjectSettings } from '../../../services/project-settings.service.js';
import { captureError } from '../../../config/sentry.js';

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

/** Аккаунты по номеру; cookie сессии — 'tok-<номер>' */
let accounts: Map<number, Account>;

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

function visitor(overrides: Partial<User>, firstMessage: string | null = null): LeadRow {
  return {
    id: 'u-1',
    projectId: 10,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: 'ws-1',
    topicId: 7,
    cardMessageId: null,
    status: 'NEW',
    phone: '+79170000017',
    sourceUrl: 'https://mebel-dom.example/kuhni',
    sourceCity: null,
    sourceIp: null,
    contactReceivedAt: new Date('2026-12-10T11:05:00Z'),
    leadHandledAt: null,
    createdAt: new Date('2026-12-10T11:00:00Z'),
    updatedAt: new Date('2026-12-10T11:05:00Z'),
    ...overrides,
    messages: firstMessage === null ? [] : [{ text: firstMessage }],
  };
}

describe('admin-leads', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    accounts = new Map([
      [4, account({})],
      [6, account({ id: 6, tgUserId: 111n, status: 'APPROVED' })],
    ]);
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(Number(token.replace('tok-', '')))
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(accounts.get(id) ?? null)
    );
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({}) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    vi.mocked(getProjectSettings).mockResolvedValue({
      timezone: 'Europe/Moscow',
    } as Awaited<ReturnType<typeof getProjectSettings>>);
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET leads', () => {
    it('should return a page of leads with dates as ISO strings and Telegram id as a string', async () => {
      vi.mocked(userRepository.findLeadPage).mockResolvedValue({
        rows: [
          visitor({}, 'Хочу кухню'),
          visitor({
            id: 'u-2',
            phone: null,
            tgUserId: 9007199254740993n,
            tgUsername: 'dasha_design',
            tgFirstName: 'Даша',
            sourceUrl: null,
            leadHandledAt: new Date('2026-12-10T12:00:00Z'),
          }),
        ],
        total: 2,
      });

      const response = await app.inject({ url: '/api/admin/projects/10/leads', headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          leads: [
            {
              id: 'u-1',
              name: null,
              phone: '+79170000017',
              tgUserId: null,
              tgUsername: null,
              sourceUrl: 'https://mebel-dom.example/kuhni',
              firstMessage: 'Хочу кухню',
              contactReceivedAt: '2026-12-10T11:05:00.000Z',
              handledAt: null,
              createdAt: '2026-12-10T11:00:00.000Z',
            },
            {
              id: 'u-2',
              name: 'Даша',
              phone: null,
              tgUserId: '9007199254740993',
              tgUsername: 'dasha_design',
              sourceUrl: null,
              firstMessage: null,
              contactReceivedAt: '2026-12-10T11:05:00.000Z',
              handledAt: '2026-12-10T12:00:00.000Z',
              createdAt: '2026-12-10T11:00:00.000Z',
            },
          ],
          total: 2,
          page: 1,
          pageSize: 50,
        },
      });
      expect(userRepository.findLeadPage).toHaveBeenCalledWith(
        10,
        { search: '', state: 'all' },
        { skip: 0, take: 50 }
      );
    });

    it('should pass the trimmed search, the state and the page to the repository', async () => {
      vi.mocked(userRepository.findLeadPage).mockResolvedValue({ rows: [], total: 0 });

      const response = await app.inject({
        url: '/api/admin/projects/10/leads?q=%20Николай%20&state=handled&page=3',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(200);
      expect(userRepository.findLeadPage).toHaveBeenCalledWith(
        10,
        { search: 'Николай', state: 'handled' },
        { skip: 100, take: 50 }
      );
    });

    it.each([
      ['state=old'],
      ['page=0'],
      ['page=abc'],
      ['q=' + 'x'.repeat(101)],
      ['q=a&q=b'],
    ])('should refuse a bad query %s with 400', async (query) => {
      const response = await app.inject({
        url: `/api/admin/projects/10/leads?${query}`,
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('INVALID_LEADS_QUERY');
      expect(userRepository.findLeadPage).not.toHaveBeenCalled();
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: '/api/admin/projects/20/leads', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND');
      expect(userRepository.findLeadPage).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: '/api/admin/projects/10/leads' });

      expect(response.statusCode).toBe(401);
    });

    it('should answer 500 and report the error when the database fails', async () => {
      const error = new Error('db down');
      vi.mocked(userRepository.findLeadPage).mockRejectedValue(error);

      const response = await app.inject({ url: '/api/admin/projects/10/leads', headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, { action: 'listLeads', projectId: 10 });
    });
  });

  describe('GET leads.csv', () => {
    const CSV_PATH = '/api/admin/projects/10/leads.csv';

    it('should export the leads of the project as CSV with BOM for Excel', async () => {
      vi.mocked(userRepository.findLeadsForExport).mockResolvedValue([
        visitor({ tgFirstName: 'Игорь', leadHandledAt: new Date('2026-12-10T12:00:00Z') }, 'Кухня; 3 м'),
      ]);

      const response = await app.inject({ url: CSV_PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(response.headers['content-disposition']).toBe('attachment; filename="leads-10.csv"');
      expect(response.headers['cache-control']).toBe('no-store');
      const lines = response.body.split('\r\n');
      expect(lines[0]).toBe(
        '\uFEFFИмя;Телефон;Telegram;Страница;Первое сообщение;Контакт появился;Обработан'
      );
      expect(lines[1]).toBe(
        "Игорь;'+79170000017;;https://mebel-dom.example/kuhni;\"Кухня; 3 м\";10.12.2026, 14:05:00 (UTC+3);10.12.2026, 15:00:00 (UTC+3)"
      );
      expect(userRepository.findLeadsForExport).toHaveBeenCalledWith(
        10,
        { search: '', state: 'all' },
        10_000
      );
    });

    it('should neutralize values that a spreadsheet would run as formulas', async () => {
      vi.mocked(userRepository.findLeadsForExport).mockResolvedValue([
        visitor(
          {
            tgFirstName: '=HYPERLINK("http://evil.example","x")',
            tgUserId: 42n,
            phone: '-2+3',
            sourceUrl: '@SUM(1)',
          },
          '\tcmd'
        ),
        visitor({ phone: '\r=1+1', tgUsername: 'evil', tgUserId: 43n, sourceUrl: null }),
      ]);

      const response = await app.inject({ url: CSV_PATH, headers: cookieOf(4) });

      const lines = response.body.split('\r\n');
      expect(lines[1]).toBe(
        `"'=HYPERLINK(""http://evil.example"",""x"")";'-2+3;42;'@SUM(1);'\tcmd;10.12.2026, 14:05:00 (UTC+3);`
      );
      expect(response.body).toContain(
        `\r\n;"'\r=1+1";https://t.me/evil;;;10.12.2026, 14:05:00 (UTC+3);`
      );
    });

    it('should export with the filter of the screen', async () => {
      vi.mocked(userRepository.findLeadsForExport).mockResolvedValue([]);

      await app.inject({ url: `${CSV_PATH}?state=new&q=917`, headers: cookieOf(4) });

      expect(userRepository.findLeadsForExport).toHaveBeenCalledWith(
        10,
        { search: '917', state: 'new' },
        10_000
      );
    });

    it('should not export the leads of a project of another account', async () => {
      const response = await app.inject({
        url: '/api/admin/projects/20/leads.csv',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(404);
      expect(userRepository.findLeadsForExport).not.toHaveBeenCalled();
    });

    it('should answer 500 and report the error when the database fails', async () => {
      const error = new Error('db down');
      vi.mocked(userRepository.findLeadsForExport).mockRejectedValue(error);

      const response = await app.inject({ url: CSV_PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, { action: 'exportLeads', projectId: 10 });
    });
  });

  describe('PUT handled', () => {
    const HANDLED_PATH = '/api/admin/projects/10/leads/u-1/handled';

    it('should mark the lead handled with the current time', async () => {
      vi.mocked(userRepository.setLeadHandled).mockResolvedValue(true);

      const response = await app.inject({
        method: 'PUT',
        url: HANDLED_PATH,
        headers: cookieOf(4),
        payload: { handled: true },
      });

      expect(response.statusCode).toBe(200);
      const { data } = response.json<{ data: { id: string; handledAt: string } }>();
      expect(data.id).toBe('u-1');
      expect(Number.isNaN(Date.parse(data.handledAt))).toBe(false);
      expect(userRepository.setLeadHandled).toHaveBeenCalledWith(10, 'u-1', expect.any(Date));
    });

    it('should clear the mark', async () => {
      vi.mocked(userRepository.setLeadHandled).mockResolvedValue(true);

      const response = await app.inject({
        method: 'PUT',
        url: HANDLED_PATH,
        headers: cookieOf(4),
        payload: { handled: false },
      });

      expect(response.json()).toEqual({ success: true, data: { id: 'u-1', handledAt: null } });
      expect(userRepository.setLeadHandled).toHaveBeenCalledWith(10, 'u-1', null);
    });

    it('should answer 404 LEAD_NOT_FOUND when the lead is not in the project', async () => {
      vi.mocked(userRepository.setLeadHandled).mockResolvedValue(false);

      const response = await app.inject({
        method: 'PUT',
        url: HANDLED_PATH,
        headers: cookieOf(4),
        payload: { handled: true },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('LEAD_NOT_FOUND');
    });

    it('should not touch a lead of a project of another account', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/admin/projects/20/leads/u-1/handled',
        headers: cookieOf(4),
        payload: { handled: true },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND');
      expect(userRepository.setLeadHandled).not.toHaveBeenCalled();
    });

    it.each([[{}], [{ handled: 'yes' }], [null]])(
      'should refuse a bad body %j with 400',
      async (payload) => {
        const response = await app.inject({
          method: 'PUT',
          url: HANDLED_PATH,
          headers: { ...cookieOf(4), 'content-type': 'application/json' },
          payload: JSON.stringify(payload),
        });

        expect(response.statusCode).toBe(400);
        expect(userRepository.setLeadHandled).not.toHaveBeenCalled();
      }
    );

    it('should answer 404 for a lead id too long to be real', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/admin/projects/10/leads/${'a'.repeat(65)}/handled`,
        headers: cookieOf(4),
        payload: { handled: true },
      });

      expect(response.statusCode).toBe(404);
      expect(userRepository.setLeadHandled).not.toHaveBeenCalled();
    });

    it('should answer 500 and report the error when the database fails', async () => {
      const error = new Error('db down');
      vi.mocked(userRepository.setLeadHandled).mockRejectedValue(error);

      const response = await app.inject({
        method: 'PUT',
        url: HANDLED_PATH,
        headers: cookieOf(4),
        payload: { handled: true },
      });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, { action: 'setLeadHandled', projectId: 10 });
    });
  });
});
