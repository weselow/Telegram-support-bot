import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project, ProjectDomain } from '../../../generated/prisma/client.js';
import type { ProjectWithLinks } from '../../../db/repositories/project.repository.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import type { WidgetPresence } from '../../../services/widget-presence.service.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

const { env } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
    SUPPORT_DOMAIN: undefined as string | undefined,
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
vi.mock('../../../services/widget-presence.service.js', () => ({
  getWidgetPresence: vi.fn(),
  getForeignWidgetHost: vi.fn(),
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
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import { getWidgetPresence } from '../../../services/widget-presence.service.js';
import { captureError } from '../../../config/sentry.js';

/** сервер-для-1с.рф в хранимом виде */
const CYRILLIC = 'xn----1-eddldb4czbcgk3p.xn--p1ai';
const KEY = 'pk_00000000000000000000000000000000';
const SEEN_AT = '2026-12-11T07:00:00Z';
const SCRIPT_URL = 'https://chat.example/chat-widget/chat-widget.js';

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
    publicKey: KEY,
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

function domain(name: string, position: number): ProjectDomain {
  return {
    id: `d-${String(position)}`,
    projectId: 10,
    domain: name,
    position,
    createdAt: new Date('2026-12-02T00:00:00Z'),
  };
}

function withLinks(name: string, domains: string[]): ProjectWithLinks {
  return {
    ...project({ name }),
    domains: domains.map((domain) => ({ domain })),
    telegramConnection: null,
  };
}

/** Что лежит в базе: название, домены проекта и последний сигнал виджета */
function stored(name: string, domains: string[], seen: WidgetPresence | Error | null): void {
  vi.mocked(projectDomainRepository.findByProjectId).mockImplementation(() =>
    Promise.resolve(domains.map((name, position) => domain(name, position)))
  );
  vi.mocked(projectRepository.findWithLinksById).mockImplementation(() =>
    Promise.resolve(withLinks(name, domains))
  );
  const presence = vi.mocked(getWidgetPresence);
  if (seen instanceof Error) {
    presence.mockRejectedValue(seen);
  } else {
    presence.mockResolvedValue(seen);
  }
}

/** Аккаунты по номеру; cookie сессии — 'tok-<номер>' */
let accounts: Map<number, Account>;

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

describe('admin-site', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.SUPPORT_DOMAIN = 'chat.example';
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
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const PATH = '/api/admin/projects/10/site';
  const NOT_FOUND = {
    success: false,
    error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
  };

  beforeEach(() => {
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({}) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    stored('Мебель Дом', ['mebel-dom.example'], null);
  });

  describe('GET', () => {
    it('should give the name, cyrillic domains, the snippet and the widget signal of the project', async () => {
      stored(
        'Мебель Дом',
        [CYRILLIC, 'mebel-dom.example'],
        { at: SEEN_AT, host: 'mebel-dom.example' }
      );

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: {
          name: 'Мебель Дом',
          domains: [
            { domain: 'сервер-для-1с.рф', lastSeenAt: null },
            { domain: 'mebel-dom.example', lastSeenAt: SEEN_AT },
          ],
          publicKey: KEY,
          scriptUrl: SCRIPT_URL,
          deletable: true,
          project: {
            id: 10,
            name: 'Мебель Дом',
            domain: 'сервер-для-1с.рф',
            connection: null,
            openTickets: 0,
            deletable: true,
          },
        },
      });
    });

    it('should build the snippet address from the widget domain when it is set', async () => {
      env.WIDGET_DOMAIN = 'widget.example';

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { scriptUrl: string } }>().data.scriptUrl).toBe(
        'https://widget.example/chat-widget/chat-widget.js'
      );
    });

    it('should build the snippet address from the service domain without the widget domain', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { scriptUrl: string } }>().data.scriptUrl).toBe(SCRIPT_URL);
    });

    it('should build the snippet address from the cabinet address without the service domain', async () => {
      env.SUPPORT_DOMAIN = undefined;

      const response = await app.inject({
        url: PATH,
        headers: { ...cookieOf(4), host: 'cabinet.example' },
      });

      expect(response.json<{ data: { scriptUrl: string } }>().data.scriptUrl).toBe(
        'http://cabinet.example/chat-widget/chat-widget.js'
      );
    });

    it('should mark only the domain the widget was last seen on', async () => {
      stored(
        'Мебель Дом',
        ['mebel-dom.example', 'www.mebel-dom.example', 'other.example'],
        { at: SEEN_AT, host: 'shop.mebel-dom.example:8443' }
      );

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { domains: unknown } }>().data.domains).toEqual([
        { domain: 'mebel-dom.example', lastSeenAt: SEEN_AT },
        { domain: 'www.mebel-dom.example', lastSeenAt: null },
        { domain: 'other.example', lastSeenAt: null },
      ]);
    });

    it('should mark the parent domain together with the subdomain the widget was seen on', async () => {
      stored(
        'Мебель Дом',
        ['mebel-dom.example', 'shop.mebel-dom.example', 'www.mebel-dom.example'],
        { at: SEEN_AT, host: 'shop.mebel-dom.example' }
      );

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.json<{ data: { domains: unknown } }>().data.domains).toEqual([
        { domain: 'mebel-dom.example', lastSeenAt: SEEN_AT },
        { domain: 'shop.mebel-dom.example', lastSeenAt: SEEN_AT },
        { domain: 'www.mebel-dom.example', lastSeenAt: null },
      ]);
    });

    it('should give the domains without the signal when Redis fails', async () => {
      stored('Мебель Дом', ['mebel-dom.example', 'www.mebel-dom.example'], new Error('redis down'));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json<{ data: { domains: unknown } }>().data.domains).toEqual([
        { domain: 'mebel-dom.example', lastSeenAt: null },
        { domain: 'www.mebel-dom.example', lastSeenAt: null },
      ]);
    });

    it('should not offer the protected project for deletion', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ id: 1 }));
      vi.mocked(projectRepository.findWithLinksById).mockResolvedValue({ ...withLinks('Первый', []), id: 1 });

      const response = await app.inject({ url: '/api/admin/projects/1/site', headers: cookieOf(4) });

      expect(response.json<{ data: { deletable: boolean; project: { deletable: boolean } } }>().data)
        .toMatchObject({ deletable: false, project: { deletable: false } });
    });

    it('should answer 500 and report when the domains cannot be read', async () => {
      vi.mocked(projectDomainRepository.findByProjectId).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'getSiteSettings',
        projectId: 10,
      });
    });

    it('should answer 404 when the project is gone by the time the view is read', async () => {
      vi.mocked(projectRepository.findWithLinksById).mockResolvedValue(null);

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: '/api/admin/projects/20/site', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(projectDomainRepository.findByProjectId).not.toHaveBeenCalled();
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

    it('should save the name and the exact domains without touching the wizard marks', async () => {
      const marks = { site: '2026-12-02T00:00:00.000Z', bot: '2026-12-03T00:00:00.000Z' };
      vi.mocked(projectRepository.findById).mockResolvedValue(project({ wizardSteps: marks }));
      // После сохранения база отдаёт уже новые название и домены
      stored('Новое имя', ['www.mebel-dom.example', CYRILLIC], null);

      const response = await put({
        name: 'Новое имя',
        domains: ['https://www.mebel-dom.example/', 'сервер-для-1с.рф', 'www.mebel-dom.example'],
      });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateSite).toHaveBeenCalledWith(10, {
        name: 'Новое имя',
        domains: ['www.mebel-dom.example', CYRILLIC],
      });
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
      expect(recordProjectEvent).toHaveBeenCalledWith(10, {
        kind: 'SETTINGS', code: 'SITE_SETTINGS_CHANGED', severity: 'INFO',
      });
      expect(response.json<{ data: { name: string; domains: unknown; scriptUrl: string } }>().data)
        .toMatchObject({
          name: 'Новое имя',
          domains: [
            { domain: 'www.mebel-dom.example', lastSeenAt: null },
            { domain: 'сервер-для-1с.рф', lastSeenAt: null },
          ],
          scriptUrl: SCRIPT_URL,
        });
    });

    it('should answer 400 INVALID_DOMAIN and save nothing for an address that is not a site', async () => {
      const response = await put({ name: 'Мебель Дом', domains: ['мебель дом сайт'] });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'INVALID_DOMAIN', message: 'Domains must be 1 to 20 site addresses' },
      });
      expect(projectRepository.updateSite).not.toHaveBeenCalled();
      expect(recordProjectEvent).not.toHaveBeenCalled();
    });

    it('should answer 400 INVALID_NAME for an empty name', async () => {
      const response = await put({ name: '   ', domains: ['mebel-dom.example'] });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('INVALID_NAME');
      expect(projectRepository.updateSite).not.toHaveBeenCalled();
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await put(
        { name: 'Новое имя', domains: ['mebel-dom.example'] },
        '/api/admin/projects/20/site'
      );

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(projectRepository.updateSite).not.toHaveBeenCalled();
    });

    it('should answer 404 and write no event when the project is gone after saving', async () => {
      vi.mocked(projectRepository.findWithLinksById).mockResolvedValue(null);

      const response = await put({ name: 'Новое имя', domains: ['mebel-dom.example'] });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(recordProjectEvent).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when saving fails', async () => {
      vi.mocked(projectRepository.updateSite).mockRejectedValue(new Error('db down'));

      const response = await put({ name: 'Новое имя', domains: ['mebel-dom.example'] });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'saveSiteSettings',
        projectId: 10,
      });
      expect(recordProjectEvent).not.toHaveBeenCalled();
    });
  });
});
