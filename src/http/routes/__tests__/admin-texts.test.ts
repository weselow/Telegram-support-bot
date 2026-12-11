import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, Project, ServiceSettings } from '../../../generated/prisma/client.js';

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
    updateTexts: vi.fn(),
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
  serviceSettingsRepository: { get: vi.fn() },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../../../db/repositories/service-settings.repository.js';
import { getVisitorText } from '../../../services/visitor-texts.service.js';
import { messages } from '../../../config/messages.js';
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

/** Что в базе: свои тексты проекта 10 и тексты сервиса */
let stored: { texts: unknown; serviceTexts: ServiceSettings['texts'] };

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

interface TextView {
  key: string;
  group: string;
  text: string;
  defaultText: string;
  changed: boolean;
}

function textsOf(response: { json: <T>() => T }): TextView[] {
  return response.json<{ data: { texts: TextView[] } }>().data.texts;
}

describe('admin-texts', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    accounts = new Map([
      [4, account({})],
      [6, account({ id: 6, tgUserId: 111n, status: 'APPROVED' })],
    ]);
    stored = { texts: null, serviceTexts: null };
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(Number(token.replace('tok-', '')))
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(accounts.get(id) ?? null)
    );
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({ texts: stored.texts }) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    vi.mocked(projectRepository.updateTexts).mockImplementation((id, texts) => {
      stored.texts = texts;
      return Promise.resolve(project({ id, texts }));
    });
    vi.mocked(serviceSettingsRepository.get).mockImplementation(() =>
      Promise.resolve({
        id: 1,
        texts: stored.serviceTexts,
        substitutions: null,
        updatedAt: new Date('2026-12-11T00:00:00Z'),
      })
    );
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const PATH = '/api/admin/projects/10/texts';
  const FOREIGN = '/api/admin/projects/20/texts';

  function put(payload: unknown, url = PATH) {
    return app.inject({ method: 'PUT', url, headers: cookieOf(4), payload: payload as object });
  }

  describe('GET', () => {
    it('should return changed false and the service text when the project has no own text', async () => {
      stored.serviceTexts = { welcome: 'Привет от сервиса' };

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(textsOf(response).find((text) => text.key === 'welcome')).toEqual({
        key: 'welcome',
        group: 'Приветствие',
        text: 'Привет от сервиса',
        defaultText: 'Привет от сервиса',
        changed: false,
      });
    });

    it('should return the own text of the project with changed true', async () => {
      stored.texts = { welcome: 'Свой привет' };

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(textsOf(response).find((text) => text.key === 'welcome')).toMatchObject({
        text: 'Свой привет',
        changed: true,
      });
    });

    it('should group the texts and leave out the welcome of the site chat', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      const texts = textsOf(response);
      expect([...new Set(texts.map((text) => text.group))]).toEqual([
        'Приветствие',
        'Просьба оставить телефон',
        'Обращение принято и закрыто',
        'Если что-то пошло не так',
        'Ответы на кнопки',
        'Прочее',
      ]);
      expect(texts.find((text) => text.key === 'callbacks.thanksClosed')?.group).toBe('Ответы на кнопки');
      expect(texts.map((text) => text.key)).not.toContain('webOnboarding.welcome');
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: FOREIGN, headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND');
      expect(serviceSettingsRepository.get).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: PATH });

      expect(response.statusCode).toBe(401);
    });

    it('should answer 500 and report when the database fails', async () => {
      vi.mocked(serviceSettingsRepository.get).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ url: PATH, headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'getProjectTexts',
        projectId: 10,
      });
    });
  });

  describe('PUT', () => {
    it('should deliver the changed text to the visitor', async () => {
      const response = await put({ texts: { welcome: 'Здравствуйте! Это «{site}», {name}.' } });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateTexts).toHaveBeenCalledWith(10, {
        welcome: 'Здравствуйте! Это «{site}», {name}.',
      });
      await expect(getVisitorText(10, 'welcome', { name: 'Анна' })).resolves.toBe(
        'Здравствуйте! Это «Мебель Дом», Анна.'
      );
      expect(textsOf(response).find((text) => text.key === 'welcome')).toMatchObject({
        text: 'Здравствуйте! Это «{site}», {name}.',
        changed: true,
      });
    });

    it('should deliver the changed answer to a button to the visitor', async () => {
      await put({ texts: { 'callbacks.thanksClosed': 'Готово, обращение закрыто.' } });

      await expect(getVisitorText(10, 'callbacks.thanksClosed')).resolves.toBe(
        'Готово, обращение закрыто.'
      );
    });

    it('should drop the own text when the field is empty', async () => {
      stored.texts = { welcome: 'Свой привет' };
      stored.serviceTexts = { welcome: 'Привет от сервиса' };

      const response = await put({ texts: { welcome: '' } });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateTexts).toHaveBeenCalledWith(10, {});
      await expect(getVisitorText(10, 'welcome')).resolves.toBe('Привет от сервиса');
      expect(textsOf(response).find((text) => text.key === 'welcome')).toMatchObject({
        changed: false,
      });
    });

    it('should return to the text from config/messages.json when neither has one', async () => {
      stored.texts = { welcome: 'Свой привет' };

      await put({ texts: { welcome: '' } });

      await expect(getVisitorText(10, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Мебель Дом')
      );
    });

    it('should keep the own texts that were not sent', async () => {
      stored.texts = { deliveryFailed: 'Не дошло' };

      const response = await put({ texts: { welcome: 'Свой привет', technicalError: 'Сбой' } });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateTexts).toHaveBeenCalledWith(10, {
        deliveryFailed: 'Не дошло',
        welcome: 'Свой привет',
        technicalError: 'Сбой',
      });
      await expect(getVisitorText(10, 'deliveryFailed')).resolves.toBe('Не дошло');
    });

    it('should keep the text of the visitor unchanged when nothing is sent', async () => {
      stored.texts = { welcome: 'Свой привет' };

      const response = await put({ texts: {} });

      expect(response.statusCode).toBe(200);
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
      await expect(getVisitorText(10, 'welcome')).resolves.toBe('Свой привет');
    });

    it('should reject an unknown placeholder with 400', async () => {
      const response = await put({ texts: { welcome: 'Здравствуйте, {imya}!' } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'UNKNOWN_PLACEHOLDERS',
          message: 'Texts use unknown placeholders',
          texts: { welcome: ['imya'] },
        },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should reject an unclosed brace', async () => {
      const response = await put({ texts: { welcome: 'Здравствуйте, {name' } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'BROKEN_PROJECT_TEXTS',
          message: 'Texts cannot be sent to the visitor as written',
          texts: { welcome: [{ kind: 'unclosed_brace' }] },
        },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should reject a text of placeholders only', async () => {
      const response = await put({ texts: { welcome: '{name} {phone}' } });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string; texts: unknown } }>().error).toMatchObject({
        code: 'BROKEN_PROJECT_TEXTS',
        texts: { welcome: [{ kind: 'placeholders_only' }] },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should reject an answer to a button longer than Telegram shows', async () => {
      const response = await put({ texts: { 'callbacks.thanksClosed': 'а'.repeat(201) } });

      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { code: string; texts: unknown } }>().error).toMatchObject({
        code: 'BROKEN_PROJECT_TEXTS',
        texts: { 'callbacks.thanksClosed': [{ kind: 'too_long', limit: 200 }] },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should reject webOnboarding.welcome', async () => {
      const response = await put({ texts: { 'webOnboarding.welcome': 'Своё приветствие' } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'TEXT_EDITED_ELSEWHERE',
          message: 'The welcome of the site chat is edited on the "Widget" tab',
        },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should refuse an invalid field and name it', async () => {
      const response = await put({ texts: { 'autoclose.topic': 'Сотрудникам' } });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'INVALID_PROJECT_TEXTS', field: 'texts.autoclose.topic' },
      });
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should refuse a body without texts', async () => {
      const response = await put({ texts: 'Привет' });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'INVALID_PROJECT_TEXTS', field: 'texts' },
      });
    });

    it('should answer 404 and save nothing for a project of another account', async () => {
      const response = await put({ texts: { welcome: 'Свой привет' } }, FOREIGN);

      expect(response.statusCode).toBe(404);
      expect(response.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND');
      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ method: 'PUT', url: PATH, payload: { texts: {} } });

      expect(response.statusCode).toBe(401);
    });

    it('should answer 500 and report when saving fails, and keep the old text', async () => {
      vi.mocked(projectRepository.updateTexts).mockRejectedValue(new Error('db down'));

      const response = await put({ texts: { welcome: 'Новый привет' } });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'saveProjectTexts',
        projectId: 10,
      });
      await expect(getVisitorText(10, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Мебель Дом')
      );
    });
  });
});
