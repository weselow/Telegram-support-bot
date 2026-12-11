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
import { getBotInfo } from '../../../services/bot-info.service.js';
import { captureError } from '../../../config/sentry.js';
import { messages } from '../../../config/messages.js';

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

describe('admin-widget-settings', () => {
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

  const PATH = '/api/admin/projects/10/widget-settings';
  const SAVED = {
    useBotIdentity: false,
    operatorName: 'Анна, Мебель Дом',
    color: '#0f766e',
    position: 'left',
    variant: 'drawer',
    greeting: 'Здравствуйте! Я Анна.',
    sound: false,
    notifications: false,
    autoOpen: true,
  };

  beforeEach(() => {
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({}) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    vi.mocked(getBotInfo).mockResolvedValue({
      name: 'Поддержка Мебель Дом',
      username: 'mebel_bot',
      avatarUrl: '/api/chat/bot-avatar',
    });
  });

  describe('GET', () => {
    it('should return defaults and the bot name and avatar for a project without settings', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          settings: {
            useBotIdentity: true,
            operatorName: '',
            color: '#0066cc',
            position: 'right',
            variant: 'auto',
            greeting: '',
            sound: true,
            notifications: true,
            autoOpen: false,
          },
          bot: {
            name: 'Поддержка Мебель Дом',
            avatarUrl: '/api/chat/bot-avatar?key=pk_00000000000000000000000000000000',
          },
          defaultGreeting: messages.webOnboarding.welcome,
        },
      });
      expect(getBotInfo).toHaveBeenCalledWith(10);
    });

    it('should return the saved settings of the project', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ widgetSettings: SAVED }));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { settings: unknown } }>().data.settings).toEqual(SAVED);
    });

    it('should return the standard greeting of the project with its placeholders filled', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(
        project({ texts: { 'webOnboarding.welcome': 'Здравствуйте! Это {site}.' } })
      );

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { defaultGreeting: string } }>().data.defaultGreeting).toBe(
        'Здравствуйте! Это Мебель Дом.'
      );
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({
        url: '/api/admin/projects/20/widget-settings',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
      });
      expect(getBotInfo).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: PATH });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('PUT', () => {
    it('should save valid settings and return them', async () => {
      vi.mocked(projectRepository.updateWidgetSettings).mockResolvedValue(project({}));

      const response = await app.inject({
        method: 'PUT',
        url: PATH,
        headers: cookieOf(4),
        payload: { ...SAVED, color: '#0F766E', operatorName: '  Анна, Мебель Дом ' },
      });

      expect(response.statusCode).toBe(200);
      expect(recordProjectEvent).toHaveBeenCalledWith(10, {
        kind: 'SETTINGS', code: 'WIDGET_SETTINGS_CHANGED', severity: 'INFO',
      });
      expect(response.json()).toEqual({ success: true, data: SAVED });
      expect(projectRepository.updateWidgetSettings).toHaveBeenCalledWith(10, SAVED);
    });

    it('should refuse invalid settings with 400 and save nothing', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: PATH,
        headers: cookieOf(4),
        payload: { ...SAVED, color: 'red' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe(
        'INVALID_WIDGET_SETTINGS'
      );
      expect(projectRepository.updateWidgetSettings).not.toHaveBeenCalled();
    });

    it('should answer 404 and save nothing for a project of another account', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/admin/projects/20/widget-settings',
        headers: cookieOf(4),
        payload: SAVED,
      });

      expect(response.statusCode).toBe(404);
      expect(projectRepository.updateWidgetSettings).not.toHaveBeenCalled();
    });

    it('should answer 500 and report the error when the database fails', async () => {
      const error = new Error('db down');
      vi.mocked(projectRepository.updateWidgetSettings).mockRejectedValue(error);

      const response = await app.inject({
        method: 'PUT',
        url: PATH,
        headers: cookieOf(4),
        payload: SAVED,
      });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'saveWidgetSettings',
        projectId: 10,
      });
    });
  });
});
