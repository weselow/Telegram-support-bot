import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getServiceBot } from '../../../bot/service-bot.js';
import { captureError } from '../../../config/sentry.js';
import {
  createLoginRequest,
  LOGIN_TTL_SECONDS,
  readLoginStatus,
} from '../../../services/admin-login.service.js';
import {
  ADMIN_REDIS_TIMEOUT_MS,
  deleteAdminSession,
} from '../../../services/admin-session.service.js';
import { checkKeyRateLimit } from '../../../services/rate-limit.service.js';
import { withTimeout } from '../../../utils/deadline.js';
import { logger } from '../../../utils/logger.js';
import {
  ADMIN_SESSION_COOKIE,
  buildCookie,
  clearedSessionCookie,
  readCookie,
  sendUnavailable,
  sessionCookie,
} from '../../utils/admin-session.js';

/** Секрет ожидания: по нему страница узнаёт, подтверждён ли вход */
const LOGIN_WAIT_COOKIE = 'admin_login_wait';
const AUTH_PATH = '/api/admin/auth';

/** Ссылок входа с одного IP: 10 в минуту — человеку хватит, роботу нет */
const LOGIN_RATE_LIMIT = { maxRequests: 10, windowSeconds: 60 };

function waitCookie(secret: string, maxAgeSeconds: number): string {
  return buildCookie(LOGIN_WAIT_COOKIE, secret, { path: AUTH_PATH, maxAgeSeconds });
}

function failUnavailable(reply: FastifyReply, error: unknown, action: string) {
  logger.error({ error, action }, 'Admin sign-in storage unavailable');
  captureError(error, { action });
  return sendUnavailable(reply);
}

async function isRateLimited(ip: string): Promise<boolean> {
  const limit = await withTimeout(
    checkKeyRateLimit(`admin-login:${ip}`, LOGIN_RATE_LIMIT),
    ADMIN_REDIS_TIMEOUT_MS,
    'Admin login rate limit'
  );
  return !limit.allowed;
}

/** Служебный бот не поднялся при запуске — ссылка вела бы к боту, который не ответит */
function sendBotUnavailable(reply: FastifyReply) {
  logger.warn('Admin login refused: service bot is not running');
  return reply.code(503).send({
    success: false,
    error: {
      code: 'SERVICE_BOT_UNAVAILABLE',
      message: 'Sign-in via Telegram is temporarily unavailable, try again later',
    },
  });
}

/** POST /api/admin/auth/login — новая ссылка на служебного бота */
async function startLogin(request: FastifyRequest, reply: FastifyReply) {
  if (getServiceBot() === null) {
    return sendBotUnavailable(reply);
  }
  try {
    if (await isRateLimited(request.ip)) {
      logger.warn({ ip: request.ip }, 'Admin login links rate limited');
      return await reply.code(429).send({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many sign-in attempts, try again in a minute',
        },
      });
    }
    const login = await createLoginRequest({
      ip: request.ip,
      userAgent: request.headers['user-agent'] ?? null,
    });
    return await reply.header('set-cookie', waitCookie(login.waitSecret, LOGIN_TTL_SECONDS)).send({
      success: true,
      data: { link: login.link, expiresInSeconds: login.expiresInSeconds },
    });
  } catch (error) {
    return failUnavailable(reply, error, 'createAdminLogin');
  }
}

/**
 * GET /api/admin/auth/login/status — страница опрашивает, пока вход не решён.
 * Подтверждён — сессия в cookie; решён иначе — секрет ожидания стирается.
 */
async function loginStatus(request: FastifyRequest, reply: FastifyReply) {
  const secret = readCookie(request.headers.cookie, LOGIN_WAIT_COOKIE) ?? '';
  try {
    const result = await readLoginStatus(secret);
    if (result.status === 'waiting' || result.status === 'opened') {
      return await reply.send({ success: true, data: { status: result.status } });
    }
    const cookies = [waitCookie('', 0)];
    if (result.status === 'confirmed') {
      cookies.push(sessionCookie(result.sessionToken));
      logger.info({ accountId: result.accountId }, 'Admin session started');
    }
    return await reply.header('set-cookie', cookies).send({
      success: true,
      data: { status: result.status },
    });
  } catch (error) {
    return failUnavailable(reply, error, 'readAdminLoginStatus');
  }
}

/** POST /api/admin/auth/logout — сессия гасится и в Redis, и в браузере */
async function logout(request: FastifyRequest, reply: FastifyReply) {
  const token = readCookie(request.headers.cookie, ADMIN_SESSION_COOKIE);
  try {
    if (token) {
      await deleteAdminSession(token);
    }
    logger.info({ hadSession: token !== null }, 'Admin logged out');
    return await reply
      .header('set-cookie', clearedSessionCookie())
      .send({ success: true, data: null });
  } catch (error) {
    return failUnavailable(reply, error, 'adminLogout');
  }
}

export function adminAuthRoutes(fastify: FastifyInstance): void {
  fastify.post(`${AUTH_PATH}/login`, startLogin);
  fastify.get(`${AUTH_PATH}/login/status`, loginStatus);
  fastify.post(`${AUTH_PATH}/logout`, logout);
}
