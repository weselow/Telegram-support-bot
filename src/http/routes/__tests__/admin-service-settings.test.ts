import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account } from '../../../generated/prisma/client.js';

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
  projectRepository: { findById: vi.fn(), findAllTexts: vi.fn() },
}));
vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn(), save: vi.fn() },
}));
vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  stopProjectBot: vi.fn(),
}));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../../../db/repositories/service-settings.repository.js';
import { captureError } from '../../../config/sentry.js';
import { messages } from '../../../config/messages.js';

function account(overrides: Partial<Account> & { id: number; tgUserId: bigint }): Account {
  return {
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

const SERVICE_OWNER = 1;
const PROJECT_OWNER = 4;
const PATH = '/api/admin/service/settings';
const SUBSTITUTIONS = { service: 'Чат поддержки', help: '@chat_support_service_bot' };

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

describe('admin-service-settings', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    const accounts = new Map([
      [SERVICE_OWNER, account({ id: SERVICE_OWNER, tgUserId: 111n })],
      [PROJECT_OWNER, account({ id: PROJECT_OWNER, tgUserId: 555n })],
    ]);
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(Number(token.replace('tok-', '')))
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(accounts.get(id) ?? null)
    );
    vi.mocked(serviceSettingsRepository.get).mockResolvedValue(null);
    vi.mocked(projectRepository.findAllTexts).mockResolvedValue([
      { id: 1, texts: null },
      { id: 2, texts: { welcome: 'Свой привет' } },
    ]);
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET', () => {
    it('should return texts with the number of projects that wrote their own', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(SERVICE_OWNER) });

      expect(response.statusCode).toBe(200);
      const { data } = response.json<{
        data: {
          projectCount: number;
          texts: { key: string; text: string; customProjects: number }[];
        };
      }>();
      expect(data.projectCount).toBe(2);
      expect(data.texts[0]).toEqual({
        key: 'welcome',
        text: messages.welcome,
        defaultText: messages.welcome,
        customProjects: 1,
      });
    });

    it('should answer 404 to a project owner who is not the service owner', async () => {
      const response = await app.inject({ url: PATH, headers: cookieOf(PROJECT_OWNER) });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Not found' },
      });
      expect(serviceSettingsRepository.get).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: PATH });

      expect(response.statusCode).toBe(401);
    });

    it('should answer 500 and report when the database fails', async () => {
      vi.mocked(serviceSettingsRepository.get).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ url: PATH, headers: cookieOf(SERVICE_OWNER) });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'getServiceSettings',
      });
    });
  });

  describe('PUT', () => {
    function put(accountId: number, payload: unknown) {
      return app.inject({
        method: 'PUT',
        url: PATH,
        headers: cookieOf(accountId),
        payload: payload as Record<string, unknown>,
      });
    }

    it('should save the texts and substitutions of the service', async () => {
      vi.mocked(serviceSettingsRepository.save).mockImplementation((data) => {
        vi.mocked(serviceSettingsRepository.get).mockResolvedValue({
          id: 1,
          texts: data.texts,
          substitutions: data.substitutions,
          updatedAt: new Date(),
        });
        return Promise.resolve({ id: 1, ...data, updatedAt: new Date() });
      });

      const response = await put(SERVICE_OWNER, {
        substitutions: SUBSTITUTIONS,
        texts: { deliveryFailed: 'Не дошло, {name}' },
      });

      expect(response.statusCode).toBe(200);
      expect(serviceSettingsRepository.save).toHaveBeenCalledWith({
        texts: { deliveryFailed: 'Не дошло, {name}' },
        substitutions: SUBSTITUTIONS,
      });
      const { data } = response.json<{
        data: { substitutions: unknown; texts: { key: string; text: string }[] };
      }>();
      expect(data.substitutions).toEqual(SUBSTITUTIONS);
      expect(data.texts.find((text) => text.key === 'deliveryFailed')?.text).toBe(
        'Не дошло, {name}'
      );
    });

    it('should answer 404 to a project owner and save nothing', async () => {
      const response = await put(PROJECT_OWNER, { substitutions: SUBSTITUTIONS, texts: {} });

      expect(response.statusCode).toBe(404);
      expect(serviceSettingsRepository.save).not.toHaveBeenCalled();
    });

    it('should refuse a text with an unknown placeholder', async () => {
      const response = await put(SERVICE_OWNER, {
        substitutions: SUBSTITUTIONS,
        texts: { welcome: 'Здравствуйте, {imya}!' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'UNKNOWN_PLACEHOLDERS',
          message: 'Texts use unknown placeholders',
          texts: { welcome: ['imya'] },
        },
      });
      expect(serviceSettingsRepository.save).not.toHaveBeenCalled();
    });

    it('should refuse a text that cannot be sent as written', async () => {
      const response = await put(SERVICE_OWNER, {
        substitutions: SUBSTITUTIONS,
        texts: { welcome: 'Здравствуйте, {name', 'callbacks.thanksClosed': 'х'.repeat(201) },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: {
          code: 'BROKEN_SERVICE_TEXTS',
          message: 'Texts cannot be sent to the visitor as written',
          texts: {
            welcome: [{ kind: 'unclosed_brace' }],
            'callbacks.thanksClosed': [{ kind: 'too_long', limit: 200 }],
          },
        },
      });
      expect(serviceSettingsRepository.save).not.toHaveBeenCalled();
    });

    it('should refuse an invalid field and name it', async () => {
      const response = await put(SERVICE_OWNER, {
        substitutions: SUBSTITUTIONS,
        texts: { 'autoclose.topic': 'Сотрудникам' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: 'INVALID_SERVICE_SETTINGS', field: 'texts.autoclose.topic' },
      });
    });

    it('should answer 500 and report when saving fails', async () => {
      vi.mocked(serviceSettingsRepository.save).mockRejectedValue(new Error('db down'));

      const response = await put(SERVICE_OWNER, { substitutions: SUBSTITUTIONS, texts: {} });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'saveServiceSettings',
      });
    });
  });
});
