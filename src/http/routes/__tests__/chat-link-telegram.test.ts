import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

vi.mock('../../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.clientsite.test',
    NODE_ENV: 'production',
  },
}));

vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    findById: vi.fn().mockResolvedValue({ id: 1, allowAnyOrigin: false }),
    findByPublicKey: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn().mockResolvedValue(null) },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkIpRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 9, resetInSeconds: 60 }),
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

import { chatRoutes } from '../chat.js';
import { SESSION_COOKIE_NAME } from '../../utils/session.js';
import { PROJECT_BOT_NOT_RUNNING } from '../../../constants/errors.js';

const SESSION_ID = '0b5c2f9e-3d4a-4c1b-9e8f-7a6b5c4d3e2f';

describe('chat', () => {
  let fastify: FastifyInstance;
  let linkTelegram: Mock;
  let loggerError: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    const webChatService = await import('../../../services/web-chat.service.js');
    linkTelegram = webChatService.linkTelegram as Mock;
    const { logger } = await import('../../../utils/logger.js');
    loggerError = logger.error as Mock;

    fastify = Fastify();
    await chatRoutes(fastify);
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  function requestLink() {
    return fastify.inject({
      method: 'POST',
      url: '/api/chat/link-telegram',
      headers: {
        origin: 'https://clientsite.test',
        cookie: `${SESSION_COOKIE_NAME}=${SESSION_ID}`,
      },
    });
  }

  describe('POST /api/chat/link-telegram', () => {
    it('should return the Telegram link', async () => {
      linkTelegram.mockResolvedValue({ telegramUrl: 'https://t.me/project_bot?start=link_x' });

      const response = await requestLink();

      expect(response.statusCode).toBe(200);
      expect(linkTelegram).toHaveBeenCalledWith(SESSION_ID);
    });

    it('should answer 503 BOT_UNAVAILABLE without an error log when the project bot is not running', async () => {
      linkTelegram.mockRejectedValue(new Error(PROJECT_BOT_NOT_RUNNING));

      const response = await requestLink();

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'BOT_UNAVAILABLE', message: 'Telegram is temporarily unavailable' },
      });
      expect(loggerError).not.toHaveBeenCalled();
    });

    it('should answer 500 and log an error on an unexpected failure', async () => {
      linkTelegram.mockRejectedValue(new Error('boom'));

      const response = await requestLink();

      expect(response.statusCode).toBe(500);
      expect(loggerError).toHaveBeenCalled();
    });
  });
});
