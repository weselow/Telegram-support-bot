import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project, ProjectEvent } from '../../../generated/prisma/client.js';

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
vi.mock('../../../db/repositories/project-event.repository.js', () => ({
  projectEventRepository: { findPage: vi.fn(), countErrorsSince: vi.fn() },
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
    findTicketPage: vi.fn(),
    findTicketInProject: vi.fn(),
  },
}));
vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    findAdminHistory: vi.fn(),
    countUndeliveredByUsers: vi.fn(),
    countFailedInProject: vi.fn(),
  },
}));
vi.mock('../../../services/resend.service.js', () => ({ resendMessage: vi.fn() }));
vi.mock('../../../services/project-settings.service.js', () => ({
  getProjectSettings: vi.fn(),
}));
vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectEventRepository } from '../../../db/repositories/project-event.repository.js';
import { captureError } from '../../../config/sentry.js';

const PATH = '/api/admin/projects/10/logs';
/** 11:05 по Саратову (UTC+4) — пояс сервиса по умолчанию */
const NOW = new Date('2026-12-11T07:05:00Z');
const FIRST_PAGE = { skip: 0, take: 20 };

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

function event(overrides: Partial<ProjectEvent> = {}): ProjectEvent {
  return {
    id: 'e-1',
    projectId: 10,
    severity: 'ERROR',
    kind: 'DELIVERY',
    code: 'DELIVERY_FAILED',
    message: 'Не удалось доставить сообщение. Проверьте подключение бота и группы.',
    userId: null,
    repeatCount: 3,
    createdAt: new Date('2026-12-11T06:00:00Z'),
    lastOccurredAt: new Date('2026-12-11T06:07:00Z'),
    ...overrides,
  };
}

/** Аккаунты по номеру; cookie сессии — 'tok-<номер>' */
let accounts: Map<number, Account>;

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

/** Проект 10 принадлежит аккаунту 4, проект 20 — аккаунту 6 */
function ownProject(overrides: Partial<Project> = {}): void {
  vi.mocked(projectRepository.findById).mockImplementation((id) =>
    Promise.resolve(id === 10 ? project(overrides) : id === 20 ? project({ id: 20, accountId: 6 }) : null)
  );
}

describe('admin-logs', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    // Подменены только часы: запрос к приложению ждёт настоящих таймеров
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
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
    ownProject();
    vi.mocked(projectEventRepository.findPage).mockResolvedValue({ rows: [], total: 0 });
    vi.mocked(projectEventRepository.countErrorsSince).mockResolvedValue(0);
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.useRealTimers();
  });

  it('should return events of the project with repeats, ticket and dates as ISO strings', async () => {
    vi.mocked(projectEventRepository.findPage).mockResolvedValue({
      rows: [
        event(),
        event({
          id: 'e-2',
          severity: 'WARNING',
          kind: 'GROUP',
          code: 'RATE_LIMITED',
          message: 'Telegram временно ограничил отправку сообщений.',
          userId: 'u-1',
          repeatCount: 1,
          lastOccurredAt: new Date('2026-12-10T11:20:00Z'),
        }),
      ],
      total: 2,
    });
    vi.mocked(projectEventRepository.countErrorsSince).mockResolvedValue(1);

    const response = await app.inject({ url: PATH, headers: cookieOf(4) });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      data: {
        items: [
          {
            id: 'e-1',
            severity: 'ERROR',
            kind: 'DELIVERY',
            code: 'DELIVERY_FAILED',
            message: 'Не удалось доставить сообщение. Проверьте подключение бота и группы.',
            repeatCount: 3,
            lastOccurredAt: '2026-12-11T06:07:00.000Z',
            userId: null,
          },
          {
            id: 'e-2',
            severity: 'WARNING',
            kind: 'GROUP',
            code: 'RATE_LIMITED',
            message: 'Telegram временно ограничил отправку сообщений.',
            repeatCount: 1,
            lastOccurredAt: '2026-12-10T11:20:00.000Z',
            userId: 'u-1',
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
        errorCount: 1,
        timezone: 'Europe/Saratov',
      },
    });
    // Без отбора — последние 30 суток
    const since = new Date('2026-11-11T07:05:00Z');
    expect(projectEventRepository.findPage).toHaveBeenCalledWith(10, { since, page: FIRST_PAGE });
    expect(projectEventRepository.countErrorsSince).toHaveBeenCalledWith(10, since);
  });

  it('should filter by severity, kind and period', async () => {
    const response = await app.inject({
      url: `${PATH}?severity=ERROR&kind=DELIVERY&period=7d&page=3`,
      headers: cookieOf(4),
    });

    expect(response.statusCode).toBe(200);
    const since = new Date('2026-12-04T07:05:00Z');
    expect(projectEventRepository.findPage).toHaveBeenCalledWith(10, {
      severity: 'ERROR',
      kind: 'DELIVERY',
      since,
      page: { skip: 40, take: 20 },
    });
    expect(response.json<{ data: { page: number; pageSize: number } }>().data).toMatchObject({
      page: 3,
      pageSize: 20,
    });
  });

  it('should start today at midnight in the time zone of the project', async () => {
    ownProject({ timezone: 'America/New_York' });

    const response = await app.inject({ url: `${PATH}?period=today`, headers: cookieOf(4) });

    expect(response.statusCode).toBe(200);
    // 02:05 в Нью-Йорке (UTC-5): сутки начались в 05:00 по UTC
    const since = new Date('2026-12-11T05:00:00Z');
    expect(projectEventRepository.findPage).toHaveBeenCalledWith(10, { since, page: FIRST_PAGE });
    expect(projectEventRepository.countErrorsSince).toHaveBeenCalledWith(10, since);
    expect(response.json<{ data: { timezone: string } }>().data.timezone).toBe('America/New_York');
  });

  it('should use the default time zone for a project without one', async () => {
    const response = await app.inject({ url: `${PATH}?period=today`, headers: cookieOf(4) });

    // Полночь в Саратове (UTC+4)
    const since = new Date('2026-12-10T20:00:00Z');
    expect(projectEventRepository.findPage).toHaveBeenCalledWith(10, { since, page: FIRST_PAGE });
    expect(response.json<{ data: { timezone: string } }>().data.timezone).toBe('Europe/Saratov');
  });

  it('should use the default time zone for a project with an unknown one', async () => {
    ownProject({ timezone: 'Mars/Olympus' });

    const response = await app.inject({ url: `${PATH}?period=today`, headers: cookieOf(4) });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ data: { timezone: string } }>().data.timezone).toBe('Europe/Saratov');
  });

  it.each([
    // Зимой Берлин на час впереди UTC, летом — на два
    ['2026-01-15T12:00:00Z', '2026-01-14T23:00:00Z'],
    ['2026-07-15T12:00:00Z', '2026-07-14T22:00:00Z'],
  ])('should take the midnight of %s itself in a zone with summer time', async (now, since) => {
    vi.setSystemTime(new Date(now));
    ownProject({ timezone: 'Europe/Berlin' });

    await app.inject({ url: `${PATH}?period=today`, headers: cookieOf(4) });

    expect(projectEventRepository.findPage).toHaveBeenCalledWith(10, {
      since: new Date(since),
      page: FIRST_PAGE,
    });
  });

  it('should count errors of the period for the caption', async () => {
    vi.mocked(projectEventRepository.countErrorsSince).mockResolvedValue(2);

    const response = await app.inject({ url: `${PATH}?severity=INFO&period=7d`, headers: cookieOf(4) });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ data: { errorCount: number } }>().data.errorCount).toBe(2);
    // Ошибки считаются за период целиком, даже когда отобраны только события
    expect(projectEventRepository.countErrorsSince).toHaveBeenCalledWith(
      10,
      new Date('2026-12-04T07:05:00Z')
    );
  });

  it('should return an empty page beyond the total', async () => {
    vi.mocked(projectEventRepository.findPage).mockResolvedValue({ rows: [], total: 25 });

    const response = await app.inject({ url: `${PATH}?page=500`, headers: cookieOf(4) });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      items: [],
      total: 25,
      page: 500,
    });
  });

  it.each([
    ['severity=critical'],
    ['severity=error'],
    ['kind=SITE'],
    ['period=90d'],
    ['period='],
    ['period=today&period=7d'],
    ['page=0'],
    ['page=10001'],
    ['page=abc'],
  ])('should answer 400 for a bad severity, kind, period or page: %s', async (query) => {
    const response = await app.inject({ url: `${PATH}?${query}`, headers: cookieOf(4) });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_LOGS_QUERY' } });
    expect(projectEventRepository.findPage).not.toHaveBeenCalled();
    expect(projectEventRepository.countErrorsSince).not.toHaveBeenCalled();
  });

  it('should answer 404 for a project of another account by its direct address', async () => {
    const response = await app.inject({ url: '/api/admin/projects/20/logs', headers: cookieOf(4) });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    expect(projectEventRepository.findPage).not.toHaveBeenCalled();
    expect(projectEventRepository.countErrorsSince).not.toHaveBeenCalled();
  });

  it('should answer 401 without a session', async () => {
    const response = await app.inject({ url: PATH });

    expect(response.statusCode).toBe(401);
  });

  it.each(['findPage', 'countErrorsSince'] as const)(
    'should answer 500 and report when %s fails',
    async (method) => {
      vi.mocked(projectEventRepository[method]).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
      expect(captureError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ action: 'listLogs', projectId: 10 })
      );
    }
  );
});
