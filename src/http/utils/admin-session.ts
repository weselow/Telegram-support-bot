import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Account } from '../../generated/prisma/client.js';
import { env } from '../../config/env.js';
import { captureError } from '../../config/sentry.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { adminRole, type AdminRole } from '../../services/admin-account.service.js';
import {
  ADMIN_SESSION_TTL_SECONDS,
  deleteAdminSession,
  touchAdminSession,
} from '../../services/admin-session.service.js';
import { logger } from '../../utils/logger.js';

/**
 * Сессия админки в cookie и общий хук её проверки для маршрутов /api/admin.
 * Cookie только для сервера (HttpOnly), не уходит с чужих сайтов
 * (SameSite=Strict) и только на /api/admin; в production — только по HTTPS.
 */

export const ADMIN_SESSION_COOKIE = 'admin_session';
export const ADMIN_API_PATH = '/api/admin';

/** Кто вошёл в админку: аккаунт, его роль и токен сессии (для выхода) */
export interface AdminSession {
  account: Account;
  role: AdminRole;
  token: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    adminSession: AdminSession | null;
  }
  interface FastifyContextConfig {
    /**
     * Маршрут открыт и для заявки (PENDING): кто я, экран заявки. Без этого
     * флага закрытая часть пускает только одобренных и владельцев сервиса —
     * заявку может подать любой пользователь Telegram.
     */
    allowPending?: boolean;
  }
}

interface CookieOptions {
  path: string;
  maxAgeSeconds: number;
}

/** Значение cookie по имени; null — нет такой */
export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

/** Заголовок Set-Cookie; срок 0 — удалить cookie */
export function buildCookie(name: string, value: string, options: CookieOptions): string {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${name}=${value}; Path=${options.path}; Max-Age=${String(options.maxAgeSeconds)}; HttpOnly; SameSite=Strict${secure}`;
}

export function sessionCookie(token: string): string {
  return buildCookie(ADMIN_SESSION_COOKIE, token, {
    path: ADMIN_API_PATH,
    maxAgeSeconds: ADMIN_SESSION_TTL_SECONDS,
  });
}

export function clearedSessionCookie(): string {
  return buildCookie(ADMIN_SESSION_COOKIE, '', { path: ADMIN_API_PATH, maxAgeSeconds: 0 });
}

function sendUnauthorized(reply: FastifyReply, withCookie: boolean) {
  if (withCookie) {
    void reply.header('set-cookie', clearedSessionCookie());
  }
  return reply.code(401).send({
    success: false,
    error: { code: 'UNAUTHORIZED', message: 'Sign in required' },
  });
}

function sendNotApproved(reply: FastifyReply) {
  return reply.code(403).send({
    success: false,
    error: { code: 'ACCOUNT_NOT_APPROVED', message: 'Your application has not been approved yet' },
  });
}

/** Одобренный аккаунт и владелец сервиса — везде; заявка — только где маршрут разрешил */
function isAdmitted(request: FastifyRequest, account: Account, role: AdminRole): boolean {
  return (
    account.status === 'APPROVED' ||
    role === 'service_owner' ||
    request.routeOptions.config.allowPending === true
  );
}

export function sendUnavailable(reply: FastifyReply) {
  return reply.code(503).send({
    success: false,
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Sign-in service is temporarily unavailable, try again in a minute',
    },
  });
}

/** Аккаунт сессии; null — сессии нет, аккаунт удалён или заблокирован */
async function loadSessionAccount(token: string): Promise<Account | null> {
  const accountId = await touchAdminSession(token);
  if (accountId === null) {
    return null;
  }
  const account = await accountRepository.findById(accountId);
  if (account && account.status !== 'BLOCKED') {
    return account;
  }
  await deleteAdminSession(token);
  logger.warn({ accountId }, 'Admin session closed: account blocked or removed');
  return null;
}

/**
 * Хук preHandler для маршрутов админки: без живой сессии — 401, заявка на
 * маршруте без allowPending — 403, Redis или база недоступны — 503. Каждое
 * обращение продлевает сессию и её cookie.
 */
export async function requireAdminSession(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const token = readCookie(request.headers.cookie, ADMIN_SESSION_COOKIE);
  if (!token) {
    return sendUnauthorized(reply, false);
  }
  let account: Account | null;
  try {
    account = await loadSessionAccount(token);
  } catch (error) {
    logger.error({ error }, 'Could not check admin session');
    captureError(error, { action: 'checkAdminSession' });
    return sendUnavailable(reply);
  }
  if (!account) {
    return sendUnauthorized(reply, true);
  }
  void reply.header('set-cookie', sessionCookie(token));
  const role = adminRole(account);
  if (!isAdmitted(request, account, role)) {
    return sendNotApproved(reply);
  }
  request.adminSession = { account, role, token };
}

/** Сессия запроса в маршруте за requireAdminSession */
export function getAdminSession(request: FastifyRequest): AdminSession {
  if (!request.adminSession) {
    throw new Error('Admin route registered without requireAdminSession');
  }
  return request.adminSession;
}
