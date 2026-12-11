import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

vi.mock('../../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.supportapp.test',
    NODE_ENV: 'production',
  },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), findByPublicKey: vi.fn() },
}));

vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn() },
}));

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkKeyRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 0, resetInSeconds: 60 }),
  checkIpRateLimit: vi.fn(),
}));

vi.mock('../../../services/geoip.service.js', () => ({
  getLocationByIp: vi.fn(),
}));

vi.mock('../../../services/web-chat.service.js', () => ({
  initSession: vi.fn(),
  getHistory: vi.fn(),
  getStatus: vi.fn(),
  sendMessage: vi.fn(),
  sendFile: vi.fn(),
  linkTelegram: vi.fn(),
  closeTicket: vi.fn(),
}));

vi.mock('../../../services/bot-info.service.js', () => ({
  getBotInfo: vi.fn(),
  getBotAvatar: vi.fn(),
}));

vi.mock('../../../services/widget-presence.service.js', () => ({
  recordWidgetPresence: vi.fn(),
  recordForeignWidgetHost: vi.fn(),
}));

import { chatRoutes } from '../chat.js';
import { clearWidgetProjectCache } from '../../utils/widget-project.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../../db/repositories/project-domain.repository.js';
import { recordWidgetPresence } from '../../../services/widget-presence.service.js';
import { logger } from '../../../utils/logger.js';

const KEY_A = 'pk_' + 'a'.repeat(32);

const PROJECTS = [
  { id: 1, publicKey: 'pk_' + '1'.repeat(32), allowAnyOrigin: false, domains: ['legacy.test'] },
  { id: 2, publicKey: KEY_A, allowAnyOrigin: false, domains: ['shop-a.test'] },
];

describe('chat (presence)', () => {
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
    vi.mocked(recordWidgetPresence).mockResolvedValue(true);

    fastify = Fastify();
    await chatRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  function presence(url: string, origin: string) {
    return fastify.inject({ method: 'POST', url, headers: { origin } });
  }

  describe('POST /api/chat/presence', () => {
    it('should record the key project with the site host taken from Origin', async () => {
      const response = await presence(`/api/chat/presence?key=${KEY_A}`, 'https://www.shop-a.test');

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('https://www.shop-a.test');
      expect(recordWidgetPresence).toHaveBeenCalledWith(2, 'www.shop-a.test');
      expect(logger.info).toHaveBeenCalledWith(
        { projectId: 2, host: 'www.shop-a.test' },
        'Widget presence recorded'
      );
    });

    it('should answer 204 without waiting for the write to Redis', async () => {
      vi.mocked(recordWidgetPresence).mockReturnValue(new Promise<boolean>(() => {}));

      const response = await presence(`/api/chat/presence?key=${KEY_A}`, 'https://shop-a.test');

      expect(response.statusCode).toBe(204);
    });

    it('should keep the port of the site in the host', async () => {
      await presence(`/api/chat/presence?key=${KEY_A}`, 'http://shop-a.test:8080');

      expect(recordWidgetPresence).toHaveBeenCalledWith(2, 'shop-a.test:8080');
    });

    it('should answer 204 without a log line when the minute limit skipped the write', async () => {
      vi.mocked(recordWidgetPresence).mockResolvedValue(false);

      const response = await presence(`/api/chat/presence?key=${KEY_A}`, 'https://shop-a.test');

      expect(response.statusCode).toBe(204);
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('should record project 1 for the old embed code without a key', async () => {
      const response = await presence('/api/chat/presence', 'https://legacy.test');

      expect(response.statusCode).toBe(204);
      expect(recordWidgetPresence).toHaveBeenCalledWith(1, 'legacy.test');
    });

    it('should answer 404 WIDGET_KEY_UNKNOWN for an unknown key and record nothing', async () => {
      const response = await presence('/api/chat/presence?key=pk_' + 'c'.repeat(32), 'https://shop-a.test');

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe('WIDGET_KEY_UNKNOWN');
      expect(response.headers['access-control-allow-origin']).toBe('https://shop-a.test');
      expect(recordWidgetPresence).not.toHaveBeenCalled();
    });

    it('should refuse a site outside the project domains and record nothing', async () => {
      const response = await presence(`/api/chat/presence?key=${KEY_A}`, 'https://foreign.test');

      expect(response.statusCode).toBe(403);
      expect(recordWidgetPresence).not.toHaveBeenCalled();
    });
  });
});
