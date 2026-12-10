import { createHash, randomBytes } from 'node:crypto';

/**
 * Случайные секреты входа в админку: токен ссылки, секрет ожидания, сессия.
 * В Redis хранится только хеш: утечка содержимого Redis не даёт войти.
 */

/** 32 байта в base64url — 43 знака */
const SECRET_BYTES = 32;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newSecretToken(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** Похоже ли значение на наш секрет: мусор отсекается без обращения к Redis */
export function isSecretToken(value: string | null | undefined): value is string {
  return typeof value === 'string' && SECRET_PATTERN.test(value);
}

export function hashSecretToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
