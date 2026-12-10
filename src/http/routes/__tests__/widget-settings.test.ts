import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

vi.mock('../../../config/env.js', () => ({
  env: { SUPPORT_DOMAIN: 'chat.supportapp.test', NODE_ENV: 'production' },
}));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), findByPublicKey: vi.fn() },
}));
vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn() },
}));
vi.mock('../../../services/bot-info.service.js', () => ({
  getBotInfo: vi.fn(),
  botAvatarUrl: vi.fn(),
}));

import { widgetSettingsRoute } from '../widget-settings.js';
import { clearWidgetProjectCache } from '../../utils/widget-project.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { getBotInfo } from '../../../services/bot-info.service.js';
import { captureError } from '../../../config/sentry.js';

const KEY_A = 'pk_' + 'a'.repeat(32);

/** Проект №1 (старая строка вставки) и проект A со своим цветом */
const PROJECTS = [
  { id: 1, publicKey: 'pk_' + '1'.repeat(32), allowAnyOrigin: false, widgetSettings: null, domains: ['legacy.test'] },
  {
    id: 2,
    publicKey: KEY_A,
    allowAnyOrigin: false,
    widgetSettings: { color: '#9d174d', position: 'left' },
    domains: ['shop-a.test'],
  },
];

describe('widget-settings', () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    clearWidgetProjectCache();
    vi.mocked(projectRepository.findById).mockImplementation(
      async (id) => (PROJECTS.find((project) => project.id === id) ?? null) as never
    );
    vi.mocked(projectRepository.findByPublicKey).mockImplementation(
      async (key) => (PROJECTS.find((project) => project.publicKey === key) ?? null) as never
    );
    vi.mocked(projectDomainRepository.findByProjectId).mockImplementation(
      async (projectId) =>
        (PROJECTS.find((project) => project.id === projectId)?.domains ?? []).map((domain) => ({
          domain,
        })) as never
    );
    vi.mocked(getBotInfo).mockImplementation((projectId, key) =>
      Promise.resolve({
        name: `Бот ${String(projectId)}`,
        username: 'bot',
        avatarUrl: key ? `/api/chat/bot-avatar?key=${key}` : '/api/chat/bot-avatar',
      })
    );

    fastify = Fastify();
    widgetSettingsRoute(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it('should give the settings of the key project to its site', async () => {
    const response = await fastify.inject({
      url: `/api/chat/widget-settings?key=${KEY_A}`,
      headers: { origin: 'https://shop-a.test' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('https://shop-a.test');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.json()).toEqual({
      success: true,
      data: {
        operatorName: 'Бот 2',
        avatarUrl: `/api/chat/bot-avatar?key=${KEY_A}`,
        color: '#9d174d',
        position: 'left',
        variant: 'auto',
        greeting: '',
        sound: true,
        notifications: true,
        autoOpen: false,
      },
    });
  });

  it('should give project 1 defaults to the old embed code without a key', async () => {
    const response = await fastify.inject({
      url: '/api/chat/widget-settings',
      headers: { origin: 'https://legacy.test' },
    });

    expect(response.statusCode).toBe(200);
    const { data } = response.json<{ data: { color: string; operatorName: string } }>();
    expect(data.color).toBe('#0066cc');
    expect(data.operatorName).toBe('Бот 1');
  });

  it('should answer 404 WIDGET_KEY_UNKNOWN for an unknown key', async () => {
    const response = await fastify.inject({
      url: `/api/chat/widget-settings?key=pk_${'c'.repeat(32)}`,
      headers: { origin: 'https://shop-a.test' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('WIDGET_KEY_UNKNOWN');
  });

  it('should refuse a site that is not a domain of the key project', async () => {
    const response = await fastify.inject({
      url: `/api/chat/widget-settings?key=${KEY_A}`,
      headers: { origin: 'https://legacy.test' },
    });

    expect(response.statusCode).toBe(403);
  });

  it('should answer 500 and report the error when the database fails', async () => {
    const error = new Error('db down');
    vi.mocked(projectRepository.findById).mockRejectedValueOnce(error);

    const response = await fastify.inject({
      url: `/api/chat/widget-settings?key=${KEY_A}`,
      headers: { origin: 'https://shop-a.test' },
    });

    expect(response.statusCode).toBe(500);
    expect(captureError).toHaveBeenCalledWith(error, {
      action: 'getPublicWidgetSettings',
      projectId: 2,
    });
  });
});
