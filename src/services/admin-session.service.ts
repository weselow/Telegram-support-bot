import { getRedisClient } from '../config/redis-client.js';
import { withTimeout } from '../utils/deadline.js';
import { hashSecretToken, isSecretToken, newSecretToken } from '../utils/secret-token.js';

/**
 * Сессии админки: случайный токен в cookie, в Redis — запись под его хешем.
 * Срок скользящий: каждое обращение продлевает его заново.
 */

export const ADMIN_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Дольше Redis не ждём: отказ лучше зависшей страницы */
export const ADMIN_REDIS_TIMEOUT_MS = 3_000;

const SESSION_KEY_PREFIX = 'admin:session:';

interface StoredSession {
  accountId: number;
  createdAt: string;
}

function sessionKey(token: string): string {
  return SESSION_KEY_PREFIX + hashSecretToken(token);
}

function parseSession(raw: string | null): StoredSession | null {
  if (raw === null) {
    return null;
  }
  const parsed = JSON.parse(raw) as Partial<StoredSession>;
  return typeof parsed.accountId === 'number' ? (parsed as StoredSession) : null;
}

/** Новая сессия аккаунта; возвращает токен для cookie */
export async function createAdminSession(accountId: number): Promise<string> {
  const token = newSecretToken();
  const session: StoredSession = { accountId, createdAt: new Date().toISOString() };
  await withTimeout(
    getRedisClient().set(
      sessionKey(token),
      JSON.stringify(session),
      'EX',
      ADMIN_SESSION_TTL_SECONDS
    ),
    ADMIN_REDIS_TIMEOUT_MS,
    'Admin session write'
  );
  return token;
}

/**
 * Номер аккаунта сессии с продлением срока. null — токена нет, он не нашего
 * вида или сессия истекла. Ошибка Redis — исключение.
 */
export async function touchAdminSession(token: string): Promise<number | null> {
  if (!isSecretToken(token)) {
    return null;
  }
  const raw = await withTimeout(
    getRedisClient().getex(sessionKey(token), 'EX', ADMIN_SESSION_TTL_SECONDS),
    ADMIN_REDIS_TIMEOUT_MS,
    'Admin session read'
  );
  return parseSession(raw)?.accountId ?? null;
}

export async function deleteAdminSession(token: string): Promise<void> {
  if (!isSecretToken(token)) {
    return;
  }
  await withTimeout(
    getRedisClient().del(sessionKey(token)),
    ADMIN_REDIS_TIMEOUT_MS,
    'Admin session delete'
  );
}
