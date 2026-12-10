import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import multipart from '@fastify/multipart';
import { randomUUID } from 'crypto';
import {
  closeTicket,
  getHistory,
  getStatus,
  initSession,
  linkTelegram,
  sendFile,
  sendMessage,
} from '../../services/web-chat.service.js';
import { getLocationByIp } from '../../services/geoip.service.js';
import { checkIpRateLimit } from '../../services/rate-limit.service.js';
import { getBotInfo, getBotAvatar } from '../../services/bot-info.service.js';
import { recordWidgetPresence } from '../../services/widget-presence.service.js';
import { logger } from '../../utils/logger.js';
import { env } from '../../config/env.js';
import { validateFile, sanitizeFilename } from '../../utils/file-validation.js';
import {
  SESSION_COOKIE_MAX_AGE,
  parseSessionIdFromCookie,
  sessionCookieNameFor,
} from '../utils/session.js';
import { resolvePageUrl } from '../utils/page-url.js';
import {
  isSessionOfOtherProject,
  openPublicWidgetRequest,
  openWidgetRequest,
  type WidgetProject,
} from '../utils/widget-project.js';
import { captureError } from '../../config/sentry.js';
import { PROJECT_BOT_NOT_RUNNING, SESSION_OF_OTHER_PROJECT } from '../../constants/errors.js';

const MESSAGE_MAX_LENGTH = 4000;
const FILE_MAX_SIZE = 20 * 1024 * 1024; // 20 MB
const CORS_METHODS = 'GET, POST, OPTIONS';

interface InitBody {
  fingerprint?: string;
  pageUrl?: string;
}

interface MessageBody {
  text: string;
  replyTo?: string;
}

interface CloseBody {
  resolved?: boolean | undefined;
  feedback?: string | undefined;
}

interface HistoryQuery {
  limit?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
}

/** Сессия из cookie проекта ключа: у каждого проекта своя cookie */
function getSessionId(request: FastifyRequest, project: WidgetProject): string | null {
  return parseSessionIdFromCookie(request.headers.cookie, sessionCookieNameFor(project.id));
}

function setSessionCookie(reply: FastifyReply, project: WidgetProject, sessionId: string): void {
  const isProduction = env.NODE_ENV === 'production';
  // Production: SameSite=None allows cross-site cookies, Secure is required for it,
  // Partitioned enables CHIPS (isolated third-party cookies per top-level site)
  // Development: SameSite=Lax (SameSite=None requires HTTPS)
  const sameSiteAttrs = isProduction
    ? '; SameSite=None; Secure; Partitioned'
    : '; SameSite=Lax';
  reply.header(
    'Set-Cookie',
    `${sessionCookieNameFor(project.id)}=${sessionId}; Path=/; Max-Age=${String(SESSION_COOKIE_MAX_AGE)}; HttpOnly${sameSiteAttrs}`
  );
}

/** Проект запроса и CORS; null — отказ уже отправлен */
function openChatRequest(request: FastifyRequest, reply: FastifyReply): Promise<WidgetProject | null> {
  return openWidgetRequest(request, reply, CORS_METHODS);
}

function sendSessionProjectMismatch(reply: FastifyReply) {
  return reply.status(403).send({
    success: false,
    error: { code: 'SESSION_PROJECT_MISMATCH', message: SESSION_OF_OTHER_PROJECT },
  });
}

/**
 * Сессия запроса, принадлежащая проекту ключа: сессию одного сайта нельзя
 * продолжить ключом другого. null — отказ уже отправлен (401, 403 или 500).
 * Неизвестную сессию пропускает — её отклонит сервис с ответом 401.
 */
async function requireProjectSession(
  request: FastifyRequest,
  reply: FastifyReply,
  project: WidgetProject
): Promise<string | null> {
  const sessionId = getSessionId(request, project);
  if (!sessionId) {
    await reply.status(401).send({
      success: false,
      error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
    });
    return null;
  }

  try {
    if (await isSessionOfOtherProject(sessionId, project.id)) {
      logger.info({ sessionId, projectId: project.id }, 'Web chat session of another project refused');
      await sendSessionProjectMismatch(reply);
      return null;
    }
  } catch (error) {
    logger.error({ error, sessionId }, 'Failed to check session project');
    captureError(error, { action: 'checkSessionProject', sessionId, projectId: project.id });
    await reply.status(500).send({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to check session' },
    });
    return null;
  }

  return sessionId;
}

export async function chatRoutes(fastify: FastifyInstance): Promise<void> {
  // Register multipart plugin for file uploads
  await fastify.register(multipart, {
    limits: {
      fileSize: FILE_MAX_SIZE,
    },
  });

  // CORS preflight handler
  fastify.options('/api/chat/*', async (request, reply) => {
    if (!(await openChatRequest(request, reply))) {
      return reply;
    }
    return reply.status(204).send();
  });

  // GET /api/chat/bot-info - Get bot information (name, avatar)
  fastify.get('/api/chat/bot-info', async (request: FastifyRequest, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    // Ключ уже проверен openChatRequest: с ним адрес аватара ведёт на бота этого проекта
    const { key } = request.query as { key?: string };

    try {
      const botInfo = await getBotInfo(project.id, key);
      return await reply.send({
        success: true,
        data: botInfo,
      });
    } catch (error) {
      logger.error({ error }, 'Failed to get bot info');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get bot info' },
      });
    }
  });

  // GET /api/chat/bot-avatar - Get bot avatar image. Картинка публичная: Origin не
  // проверяется, тег img страницы самого сервиса шлёт запрос без него
  fastify.get('/api/chat/bot-avatar', async (request: FastifyRequest, reply) => {
    const project = await openPublicWidgetRequest(request, reply);
    if (!project) {
      return reply;
    }

    try {
      const avatar = await getBotAvatar(project.id);

      // Cache for 1 hour (same as service cache TTL)
      reply.header('Cache-Control', 'public, max-age=3600');
      reply.header('Content-Type', avatar.contentType);

      return await reply.send(avatar.data);
    } catch (error) {
      logger.error({ error }, 'Failed to get bot avatar');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get bot avatar' },
      });
    }
  });

  // POST /api/chat/presence - сигнал «я на связи»: страница с виджетом загрузилась.
  // Без тела и без Content-Type, поэтому браузер шлёт его без предварительного запроса.
  // Сайт берётся из Origin: openChatRequest пропускает только проверенный Origin
  fastify.post('/api/chat/presence', async (request: FastifyRequest, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    // Ответ не ждёт Redis: медленный Redis не должен задерживать кнопку чата на сайте.
    // recordWidgetPresence не бросает — свой сбой пишет в журнал и Sentry сама
    const host = new URL(request.headers.origin ?? '').host;
    void recordWidgetPresence(project.id, host).then((recorded) => {
      if (recorded) {
        logger.info({ projectId: project.id, host }, 'Widget presence recorded');
      }
    });
    return reply.status(204).send();
  });

  // POST /api/chat/init - Initialize session
  // Body is nullable on purpose: a request may carry a JSON literal null
  fastify.post('/api/chat/init', async (request: FastifyRequest<{ Body: InitBody | null }>, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const ip = request.ip;

    // Rate limiting
    const rateLimitResult = await checkIpRateLimit(ip);
    if (!rateLimitResult.allowed) {
      reply.header('Retry-After', rateLimitResult.resetInSeconds);
      return reply.status(429).send({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many requests' },
      });
    }

    // Get or create session ID
    let sessionId = getSessionId(request, project);
    let isNewCookie = false;

    if (!sessionId) {
      sessionId = randomUUID();
      isNewCookie = true;
    }

    // Get GeoIP for source city
    const geoResult = await getLocationByIp(ip);
    const referer = request.headers.referer ?? request.headers.referrer ?? undefined;
    const pageUrl = resolvePageUrl(
      request.body?.pageUrl,
      request.headers.origin,
      referer as string | undefined
    );

    try {
      const result = await initSession(sessionId, project.id, {
        url: pageUrl,
        city: geoResult.city ?? undefined,
        ip,
      });

      if (isNewCookie) {
        setSessionCookie(reply, project, sessionId);
      }

      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      if ((error as Error).message === SESSION_OF_OTHER_PROJECT) {
        logger.info({ sessionId, projectId: project.id }, 'Web chat session of another project refused');
        return sendSessionProjectMismatch(reply);
      }
      logger.error({ error, sessionId }, 'Failed to init chat session');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to initialize session' },
      });
    }
  });

  // GET /api/chat/history - Get message history
  fastify.get('/api/chat/history', async (request: FastifyRequest<{ Querystring: HistoryQuery }>, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    const { limit, before, after } = request.query;

    try {
      const result = await getHistory(sessionId, {
        limit: limit ? parseInt(limit, 10) : undefined,
        before,
        after,
      });

      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      if ((error as Error).message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to get chat history');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get history' },
      });
    }
  });

  // GET /api/chat/status - Get ticket status
  fastify.get('/api/chat/status', async (request: FastifyRequest, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    try {
      const result = await getStatus(sessionId);
      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      if ((error as Error).message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to get chat status');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get status' },
      });
    }
  });

  // POST /api/chat/message - Send a message (fallback for no WebSocket)
  fastify.post('/api/chat/message', async (request: FastifyRequest<{ Body: MessageBody }>, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    const { text } = request.body;

    if (!text || typeof text !== 'string') {
      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_MESSAGE', message: 'Message text is required' },
      });
    }

    if (text.length > MESSAGE_MAX_LENGTH) {
      return reply.status(400).send({
        success: false,
        error: { code: 'MESSAGE_TOO_LONG', message: `Message exceeds ${String(MESSAGE_MAX_LENGTH)} characters` },
      });
    }

    // Rate limiting
    const rateLimitResult = await checkIpRateLimit(request.ip);
    if (!rateLimitResult.allowed) {
      reply.header('Retry-After', rateLimitResult.resetInSeconds);
      return reply.status(429).send({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many requests' },
      });
    }

    const { replyTo } = request.body;

    try {
      const message = await sendMessage(sessionId, text, replyTo);
      return await reply.status(201).send({
        success: true,
        data: {
          messageId: message.id,
          timestamp: message.timestamp,
        },
      });
    } catch (error) {
      if ((error as Error).message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to send chat message');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to send message' },
      });
    }
  });

  // POST /api/chat/upload - Upload a file
  fastify.post('/api/chat/upload', async (request: FastifyRequest, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    // Rate limiting
    const rateLimitResult = await checkIpRateLimit(request.ip);
    if (!rateLimitResult.allowed) {
      reply.header('Retry-After', rateLimitResult.resetInSeconds);
      return reply.status(429).send({
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many requests' },
      });
    }

    try {
      const data = await request.file();
      if (!data) {
        return await reply.status(400).send({
          success: false,
          error: { code: 'NO_FILE', message: 'No file uploaded' },
        });
      }

      const mimeType = data.mimetype;
      const originalFilename = data.filename;
      const fileBuffer = await data.toBuffer();
      const fileSize = fileBuffer.length;

      // Validate file type and size
      const validation = validateFile(mimeType, fileSize);
      if (!validation.valid || !validation.category) {
        return await reply.status(400).send({
          success: false,
          error: validation.error ?? { code: 'INVALID_FILE_TYPE', message: 'Invalid file' },
        });
      }

      const sanitizedFilename = sanitizeFilename(originalFilename);

      const result = await sendFile(
        sessionId,
        fileBuffer,
        sanitizedFilename,
        mimeType,
        validation.category
      );

      return await reply.status(201).send({
        success: true,
        data: result,
      });
    } catch (error) {
      if ((error as Error).message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to upload file');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to upload file' },
      });
    }
  });

  // POST /api/chat/link-telegram - Get Telegram deep link
  fastify.post('/api/chat/link-telegram', async (request: FastifyRequest, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    try {
      const result = await linkTelegram(sessionId);
      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      if ((error as Error).message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      if ((error as Error).message === PROJECT_BOT_NOT_RUNNING) {
        // Состояние проекта, а не сбой: сервис уже написал warn с проектом
        return reply.status(503).send({
          success: false,
          error: { code: 'BOT_UNAVAILABLE', message: 'Telegram is temporarily unavailable' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to generate Telegram link');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to generate link' },
      });
    }
  });

  // POST /api/chat/close - Close ticket
  fastify.post('/api/chat/close', async (request: FastifyRequest<{ Body: CloseBody }>, reply) => {
    const project = await openChatRequest(request, reply);
    if (!project) {
      return reply;
    }

    const sessionId = await requireProjectSession(request, reply, project);
    if (!sessionId) {
      return reply;
    }

    const { resolved, feedback } = request.body;
    const resolvedValue = resolved ?? true;

    try {
      const result = await closeTicket(sessionId, resolvedValue, feedback);
      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      const message = (error as Error).message;
      if (message === 'Session not found') {
        return reply.status(401).send({
          success: false,
          error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' },
        });
      }
      if (message === 'Ticket already closed') {
        return reply.status(400).send({
          success: false,
          error: { code: 'TICKET_CLOSED', message: 'Ticket is already closed' },
        });
      }
      logger.error({ error, sessionId }, 'Failed to close ticket');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to close ticket' },
      });
    }
  });
}
