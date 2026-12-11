import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project } from '../../../generated/prisma/client.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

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
    updateTiming: vi.fn(),
  },
}));
vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  getSupportDesk: vi.fn(),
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
  userRepository: { countOpenByProject: vi.fn() },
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
import { getProjectBot, getSupportDesk } from '../../../bot/bot-registry.js';
import { defaultSettings } from '../../../config/settings.js';
import { GrammyError } from 'grammy';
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

describe('admin-timing', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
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
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const PATH = '/api/admin/projects/10/timing';
  const VALID = {
    firstReminderMinutes: 5,
    secondReminderMinutes: 15,
    escalationMinutes: 60,
    autocloseDays: 3,
    timezone: 'Europe/Moscow',
    escalationTgUserId: '555',
  };

  const getChatAdministrators = vi.fn();
  const sendChatAction = vi.fn();
  const api = { getChatAdministrators, sendChatAction };

  function forbidden(): GrammyError {
    return new GrammyError(
      'Call to sendChatAction failed',
      { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation" },
      'sendChatAction',
      {}
    );
  }

  beforeEach(() => {
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({}) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    vi.mocked(projectRepository.findWithLinksById).mockResolvedValue({
      ...project({}),
      domains: [],
      telegramConnection: { status: 'ACTIVE', groupId: -100123n, botUsername: 'mebel_bot' },
    });
    vi.mocked(projectRepository.updateTiming).mockImplementation((id, data) =>
      Promise.resolve(project({ id, ...data }))
    );
    vi.mocked(getSupportDesk).mockReturnValue({
      api: api as never,
      projectId: 10,
      groupId: -100123,
    });
    vi.mocked(getProjectBot).mockReturnValue({ api } as never);
    getChatAdministrators.mockResolvedValue([
      { status: 'creator', user: { id: 555, is_bot: false, first_name: 'Иван', username: 'owner_name' } },
      { status: 'administrator', user: { id: 600, is_bot: false, first_name: 'Ольга', username: 'olga' } },
      { status: 'administrator', user: { id: 700, is_bot: false, first_name: 'Анна' } },
      { status: 'administrator', user: { id: 900, is_bot: true, first_name: 'Бот' } },
    ]);
    sendChatAction.mockImplementation((chatId: number) =>
      chatId === 700 ? Promise.reject(forbidden()) : Promise.resolve(true)
    );
  });

  describe('GET', () => {
    it('should return the defaults, the owner as the senior and the group admins', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          settings: {
            firstReminderMinutes: defaultSettings.sla.firstReminderMinutes,
            secondReminderMinutes: defaultSettings.sla.secondReminderMinutes,
            escalationMinutes: defaultSettings.sla.escalationMinutes,
            autocloseDays: defaultSettings.autoclose.days,
            timezone: defaultSettings.timezone,
            escalationTgUserId: '555',
          },
          defaults: {
            firstReminderMinutes: defaultSettings.sla.firstReminderMinutes,
            secondReminderMinutes: defaultSettings.sla.secondReminderMinutes,
            escalationMinutes: defaultSettings.sla.escalationMinutes,
            autocloseDays: defaultSettings.autoclose.days,
            timezone: defaultSettings.timezone,
          },
          seniors: [
            { tgUserId: '555', name: 'Иван', username: 'owner_name', isOwner: true, inGroup: true, canMessage: true },
            { tgUserId: '600', name: 'Ольга', username: 'olga', isOwner: false, inGroup: true, canMessage: true },
            { tgUserId: '700', name: 'Анна', username: null, isOwner: false, inGroup: true, canMessage: false },
          ],
          botUsername: 'mebel_bot',
        },
      });
    });

    it('should mark a senior who has not pressed Start as unable to receive messages', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ escalationTgUserId: 700n }));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      const data = response.json<{
        data: { settings: { escalationTgUserId: string }; seniors: { tgUserId: string; canMessage: boolean }[] };
      }>().data;
      expect(data.settings.escalationTgUserId).toBe('700');
      expect(data.seniors.find((senior) => senior.tgUserId === '700')?.canMessage).toBe(false);
    });

    it('should keep a chosen senior who left the group admins in the list', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ escalationTgUserId: 800n }));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      const seniors = response.json<{ data: { seniors: unknown[] } }>().data.seniors;
      expect(seniors).toContainEqual({
        tgUserId: '800',
        name: null,
        username: null,
        isOwner: false,
        inGroup: false,
        canMessage: true,
      });
    });

    it('should show only the owner with an unknown readiness when the bot is not running', async () => {
      vi.mocked(getSupportDesk).mockReturnValue(null);
      vi.mocked(getProjectBot).mockReturnValue(null);

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { seniors: unknown[] } }>().data.seniors).toEqual([
        { tgUserId: '555', name: 'Иван', username: 'owner_name', isOwner: true, inGroup: false, canMessage: null },
      ]);
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: '/api/admin/projects/20/timing', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND');
      expect(getChatAdministrators).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: PATH });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('PUT', () => {
    async function put(payload: object, url = PATH) {
      return app.inject({ method: 'PUT', url, headers: cookieOf(4), payload });
    }

    it('should save the terms and keep the owner as the senior with null', async () => {
      const response = await put(VALID);

      expect(response.statusCode).toBe(200);
      expect(recordProjectEvent).toHaveBeenCalledWith(10, {
        kind: 'SETTINGS', code: 'TIMING_SETTINGS_CHANGED', severity: 'INFO',
      });
      expect(projectRepository.updateTiming).toHaveBeenCalledWith(10, {
        slaFirstReminderMinutes: 5,
        slaSecondReminderMinutes: 15,
        slaEscalationMinutes: 60,
        autocloseDays: 3,
        timezone: 'Europe/Moscow',
        escalationTgUserId: null,
      });
      expect(response.json<{ data: { settings: unknown } }>().data.settings).toEqual(VALID);
    });

    it('should save a group admin as the senior', async () => {
      await put({ ...VALID, escalationTgUserId: '600' });

      expect(projectRepository.updateTiming).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ escalationTgUserId: 600n })
      );
    });

    it.each([
      ['second before first', { secondReminderMinutes: 4 }],
      ['second equal to first', { secondReminderMinutes: 5 }],
      ['senior message before second', { escalationMinutes: 15 }],
    ])('should refuse the wrong order of reminders: %s', async (_name, change) => {
      const response = await put({ ...VALID, ...change });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('TIMING_ORDER');
      expect(projectRepository.updateTiming).not.toHaveBeenCalled();
    });

    it.each([
      ['zero minutes', { firstReminderMinutes: 0 }],
      ['fractional minutes', { firstReminderMinutes: 1.5 }],
      ['minutes as a string', { secondReminderMinutes: '15' }],
      ['more than a week', { escalationMinutes: 7 * 24 * 60 + 1 }],
      ['zero days', { autocloseDays: 0 }],
      ['unknown time zone', { timezone: 'Mars/Olympus' }],
      ['empty time zone', { timezone: '' }],
      ['senior as a number', { escalationTgUserId: 600 }],
      ['senior not a number', { escalationTgUserId: '@olga' }],
    ])('should refuse invalid settings: %s', async (_name, change) => {
      const response = await put({ ...VALID, ...change });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('INVALID_TIMING_SETTINGS');
      expect(projectRepository.updateTiming).not.toHaveBeenCalled();
    });

    it('should refuse a senior who is neither the owner nor a group admin', async () => {
      const response = await put({ ...VALID, escalationTgUserId: '12345' });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('UNKNOWN_SENIOR');
      expect(projectRepository.updateTiming).not.toHaveBeenCalled();
    });

    it('should answer 404 and save nothing for a project of another account', async () => {
      const response = await put(VALID, '/api/admin/projects/20/timing');

      expect(response.statusCode).toBe(404);
      expect(projectRepository.updateTiming).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when the database fails', async () => {
      vi.mocked(projectRepository.updateTiming).mockRejectedValue(new Error('db down'));

      const response = await put(VALID);

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'saveTimingSettings',
        projectId: 10,
      });
    });
  });

  describe('DELETE', () => {
    it('should return every field to the default with null', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(
        project({ slaFirstReminderMinutes: 5, timezone: 'Europe/Moscow', escalationTgUserId: 600n })
      );

      const response = await app.inject({ method: 'DELETE', url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(recordProjectEvent).toHaveBeenCalledWith(10, {
        kind: 'SETTINGS', code: 'TIMING_SETTINGS_RESET', severity: 'INFO',
      });
      expect(projectRepository.updateTiming).toHaveBeenCalledWith(10, {
        slaFirstReminderMinutes: null,
        slaSecondReminderMinutes: null,
        slaEscalationMinutes: null,
        autocloseDays: null,
        timezone: null,
        escalationTgUserId: null,
      });
      const settings = response.json<{ data: { settings: { firstReminderMinutes: number; escalationTgUserId: string } } }>()
        .data.settings;
      expect(settings.firstReminderMinutes).toBe(defaultSettings.sla.firstReminderMinutes);
      expect(settings.escalationTgUserId).toBe('555');
    });

    it('should answer 404 for a project of another account', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/admin/projects/20/timing',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(404);
      expect(projectRepository.updateTiming).not.toHaveBeenCalled();
    });
  });
});
