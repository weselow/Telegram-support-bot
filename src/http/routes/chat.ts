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
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';
import { logger } from '../../utils/logger.js';
import { env } from '../../config/env.js';
import { isOriginAllowedByConfig } from '../../utils/cors.js';
import { validateFile, sanitizeFilename } from '../../utils/file-validation.js';
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE,
  parseSessionIdFromCookie,
} from '../utils/session.js';
import { resolvePageUrl } from '../utils/page-url.js';

const MESSAGE_MAX_LENGTH = 4000;
const FILE_MAX_SIZE = 20 * 1024 * 1024; // 20 MB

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

function getSessionId(request: FastifyRequest): string | null {
  return parseSessionIdFromCookie(request.headers.cookie);
}

function setSessionCookie(reply: FastifyReply, sessionId: string): void {
  const isProduction = env.NODE_ENV === 'production';
  // Production: SameSite=None allows cross-site cookies, Secure is required for it,
  // Partitioned enables CHIPS (isolated third-party cookies per top-level site)
  // Development: SameSite=Lax (SameSite=None requires HTTPS)
  const sameSiteAttrs = isProduction
    ? '; SameSite=None; Secure; Partitioned'
    : '; SameSite=Lax';
  reply.header(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; Max-Age=${String(SESSION_COOKIE_MAX_AGE)}; HttpOnly${sameSiteAttrs}`
  );
}

/**
 * Set CORS headers if origin is allowed
 * @returns false if origin not allowed (caller should return 403)
 */
function setCorsHeaders(request: FastifyRequest, reply: FastifyReply): boolean {
  const origin = request.headers.origin;

  if (!isOriginAllowedByConfig(origin)) {
    return false;
  }

  reply.header('Access-Control-Allow-Origin', origin);
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type');
  reply.header('Access-Control-Max-Age', '86400');

  return true;
}

function sendCorsError(reply: FastifyReply) {
  return reply.status(403).send({
    success: false,
    error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
  });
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }
    return reply.status(204).send();
  });

  // GET /api/chat/bot-info - Get bot information (name, avatar)
  fastify.get('/api/chat/bot-info', async (request: FastifyRequest, reply) => {
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    try {
      // Проект виджета маршрут пока не знает — бот проекта по умолчанию (до 9u9.5.5)
      const botInfo = await getBotInfo(DEFAULT_PROJECT_ID);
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

  // GET /api/chat/bot-avatar - Get bot avatar image
  fastify.get('/api/chat/bot-avatar', async (request: FastifyRequest, reply) => {
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    try {
      // Проект виджета маршрут пока не знает — бот проекта по умолчанию (до 9u9.5.5)
      const avatar = await getBotAvatar(DEFAULT_PROJECT_ID);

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

  // POST /api/chat/init - Initialize session
  // Body is nullable on purpose: a request may carry a JSON literal null
  fastify.post('/api/chat/init', async (request: FastifyRequest<{ Body: InitBody | null }>, reply) => {
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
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
    let sessionId = getSessionId(request);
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
      const result = await initSession(sessionId, pageUrl, geoResult.city ?? undefined, ip);

      if (isNewCookie) {
        setSessionCookie(reply, sessionId);
      }

      return await reply.send({
        success: true,
        data: result,
      });
    } catch (error) {
      logger.error({ error, sessionId }, 'Failed to init chat session');
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to initialize session' },
      });
    }
  });

  // GET /api/chat/history - Get message history
  fastify.get('/api/chat/history', async (request: FastifyRequest<{ Querystring: HistoryQuery }>, reply) => {
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
      });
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
      });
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
      });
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
      });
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
      if ((error as Error).message === 'Project bot is not running') {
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
    if (!setCorsHeaders(request, reply)) {
      return sendCorsError(reply);
    }

    const sessionId = getSessionId(request);
    if (!sessionId) {
      return reply.status(401).send({
        success: false,
        error: { code: 'SESSION_NOT_FOUND', message: 'No session cookie' },
      });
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
