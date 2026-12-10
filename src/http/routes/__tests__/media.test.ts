import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, MessageMap, Project } from '../../../generated/prisma/client.js';

const { env } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
    TOKEN_ENCRYPTION_KEY: 'dW5pdC10ZXN0LWtleS11bml0LXRlc3Qta2V5LTMyYnk=',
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
  },
}));
vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { countOpenByProject: vi.fn() },
}));
vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    findByMediaFileIdForVisitor: vi.fn(),
    findByMediaFileIdInProject: vi.fn(),
  },
}));
vi.mock('../../../bot/bot-registry.js', () => ({ getProjectBot: vi.fn() }));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { mediaRoutes } from '../media.routes.js';
import { MEDIA_URL_TTL_SECONDS, signMediaPath } from '../../../utils/media-url.js';
import { adminRoutes } from '../admin/index.js';
import { getProjectBot } from '../../../bot/bot-registry.js';
import { messageRepository } from '../../../db/repositories/message.repository.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { captureError } from '../../../config/sentry.js';

const FILE_ID = 'AgACAgIAAxkBAAIBc2Zfile';
const SESSION = '11111111-2222-4333-8444-555555555555';
const FILE_BYTES = Buffer.from('jpeg-bytes');

function message(overrides: Partial<MessageMap> = {}): MessageMap {
  return {
    id: 'msg-1',
    userId: 'user-1',
    dmMessageId: null,
    topicMessageId: 100,
    direction: 'SUPPORT_TO_USER',
    channel: 'WEB',
    text: '',
    mediaFileId: FILE_ID,
    mediaType: 'IMAGE',
    mediaDuration: null,
    deliveryStatus: 'DELIVERED',
    deliveryError: null,
    isInternal: false,
    authorTgUserId: null,
    authorName: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

function account(overrides: Partial<Account> = {}): Account {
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

function project(overrides: Partial<Project> = {}): Project {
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

/** Боты проектов по номеру: у каждого свой токен и свой getFile */
function projectBot(projectId: number) {
  return {
    token: `token-${String(projectId)}`,
    api: {
      getFile: vi.fn().mockResolvedValue({ file_id: FILE_ID, file_path: 'photos/file_1.jpg' }),
    },
  };
}

let bots: Map<number, ReturnType<typeof projectBot>>;
let fetchMock: ReturnType<typeof vi.fn>;

describe('media.routes', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    bots = new Map([
      [1, projectBot(1)],
      [7, projectBot(7)],
      [10, projectBot(10)],
    ]);
    vi.mocked(getProjectBot).mockImplementation(
      (id) => (bots.get(id) ?? null) as unknown as ReturnType<typeof getProjectBot>
    );
    fetchMock = vi.fn().mockResolvedValue(new Response(FILE_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(null);
    vi.mocked(messageRepository.findByMediaFileIdInProject).mockResolvedValue(null);
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(token === 'tok-4' ? 4 : token === 'tok-5' ? 5 : null)
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(id === 4 ? account() : id === 5 ? account({ id: 5, tgUserId: 556n }) : null)
    );
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(id === 10 ? project() : id === 11 ? project({ id: 11, accountId: 5 }) : null)
    );
    app = Fastify();
    await app.register(mediaRoutes);
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });

  function getVisitorMedia(path: string, cookie?: string) {
    return app.inject({
      method: 'GET',
      url: path,
      headers: cookie === undefined ? {} : { cookie },
    });
  }

  const NOT_FOUND = {
    success: false,
    error: { code: 'FILE_NOT_FOUND', message: 'File not found' },
  };

  describe('GET /api/media/:fileId', () => {
    it('should serve a file by its signed link without any cookie through the bot of its project', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(message());

      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(FILE_BYTES);
      expect(response.headers['content-type']).toBe('image/jpeg');
      expect(response.headers['cache-control']).toBe('private, max-age=86400');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(messageRepository.findByMediaFileIdForVisitor).toHaveBeenCalledWith(FILE_ID, 7);
      expect(bots.get(7)?.api.getFile).toHaveBeenCalledWith(FILE_ID, expect.any(AbortSignal));
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.telegram.org/file/bottoken-7/photos/file_1.jpg',
        expect.anything()
      );
    });

    it('should limit getFile and the download by one time limit', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(message());

      await getVisitorMedia(signMediaPath(FILE_ID, 7));

      const signal = bots.get(7)?.api.getFile.mock.calls[0]?.[1] as unknown;
      const init = fetchMock.mock.calls[0]?.[1] as { signal?: unknown } | undefined;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal).toBe(signal);
    });

    it('should refuse a link with the project number changed without looking the file up', async () => {
      const signed = signMediaPath(FILE_ID, 7);

      const response = await getVisitorMedia(signed.replace('?p=7&', '?p=1&'));

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(messageRepository.findByMediaFileIdForVisitor).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should refuse the signature of another file', async () => {
      const signed = signMediaPath('AgACAgIAAxkBotherfile', 7);

      const response = await getVisitorMedia(signed.replace('AgACAgIAAxkBotherfile', FILE_ID));

      expect(response.statusCode).toBe(404);
      expect(messageRepository.findByMediaFileIdForVisitor).not.toHaveBeenCalled();
    });

    it('should refuse an expired link', async () => {
      const response = await getVisitorMedia(
        signMediaPath(FILE_ID, 7, Date.now() - (MEDIA_URL_TTL_SECONDS + 60) * 1000)
      );

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(messageRepository.findByMediaFileIdForVisitor).not.toHaveBeenCalled();
    });

    it('should refuse a link without signature even with a visitor session cookie', async () => {
      const response = await getVisitorMedia(
        `/api/media/${FILE_ID}`,
        `webchat_session=${SESSION}; webchat_session_p7=${SESSION}`
      );

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(messageRepository.findByMediaFileIdForVisitor).not.toHaveBeenCalled();
    });

    it('should refuse a signed file that is not in a visitor message of the project with the same answer', async () => {
      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(NOT_FOUND);
      expect(messageRepository.findByMediaFileIdForVisitor).toHaveBeenCalledWith(FILE_ID, 7);
      expect(bots.get(7)?.api.getFile).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should reject a malformed file id', async () => {
      const short = await getVisitorMedia(signMediaPath('short', 7));
      const strange = await getVisitorMedia('/api/media/AgACAgIAAx%2E%2E%2Fbad');

      expect(short.statusCode).toBe(400);
      expect(strange.statusCode).toBe(400);
      expect(messageRepository.findByMediaFileIdForVisitor).not.toHaveBeenCalled();
    });

    it('should answer 503 when the bot of the project is not running', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(message());
      bots.delete(7);

      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when the access check fails', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockRejectedValue(
        new Error('db down')
      );

      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ action: 'checkMediaAccess', projectId: 7 })
      );
    });

    it('should answer 502 when Telegram does not give the file', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(message());
      fetchMock.mockResolvedValue(new Response('gone', { status: 404 }));

      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(502);
    });

    it('should answer 500 and report when Telegram fails', async () => {
      vi.mocked(messageRepository.findByMediaFileIdForVisitor).mockResolvedValue(message());
      bots.get(7)?.api.getFile.mockRejectedValue(new Error('Bad Request: invalid file_id'));

      const response = await getVisitorMedia(signMediaPath(FILE_ID, 7));

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ action: 'proxyMediaFile', projectId: 7 })
      );
    });
  });

  describe('GET /api/admin/projects/:projectId/media/:fileId', () => {
    function getAdminMedia(projectId: number, cookie?: string) {
      return app.inject({
        method: 'GET',
        url: `/api/admin/projects/${String(projectId)}/media/${FILE_ID}`,
        headers: cookie === undefined ? {} : { cookie },
      });
    }

    it('should serve a file of the owner project, internal notes included', async () => {
      vi.mocked(messageRepository.findByMediaFileIdInProject).mockResolvedValue(
        message({ isInternal: true })
      );

      const response = await getAdminMedia(10, 'admin_session=tok-4');

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(FILE_BYTES);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(messageRepository.findByMediaFileIdInProject).toHaveBeenCalledWith(FILE_ID, 10);
      expect(bots.get(10)?.api.getFile).toHaveBeenCalledWith(FILE_ID, expect.any(AbortSignal));
    });

    it('should refuse a file that is not in the project', async () => {
      const response = await getAdminMedia(10, 'admin_session=tok-4');

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: { code: 'FILE_NOT_FOUND', message: 'File not found' },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should refuse a project of another account without looking the file up', async () => {
      const response = await getAdminMedia(11, 'admin_session=tok-4');

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
      expect(messageRepository.findByMediaFileIdInProject).not.toHaveBeenCalled();
    });

    it('should refuse a request without an admin session', async () => {
      const anonymous = await getAdminMedia(10);
      const visitor = await getAdminMedia(10, `webchat_session=${SESSION}`);

      expect(anonymous.statusCode).toBe(401);
      expect(visitor.statusCode).toBe(401);
      expect(messageRepository.findByMediaFileIdInProject).not.toHaveBeenCalled();
    });
  });
});
