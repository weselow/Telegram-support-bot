import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Подписанный адрес вложения для виджета: /api/media/<fileId>?p=<проект>&e=<срок>&s=<подпись>.
 * Подпись — HMAC-SHA256 по file_id, номеру проекта и сроку, поэтому адрес
 * открывает один файл одного проекта и только до срока. Адрес получает лишь
 * владелец сессии — из истории или своего веб-сокета, а браузер открывает его
 * без cookie: в теге img, в новой вкладке, при запрещённых сторонних cookie.
 */

/** Сколько живёт адрес: история перечитывается при каждом подключении и выдаёт свежие */
export const MEDIA_URL_TTL_SECONDS = 24 * 60 * 60;

/** Наибольший номер, который помещается в столбец projects.id (int4) */
const MAX_PROJECT_ID = 2_147_483_647;
const PROJECT_ID_PATTERN = /^[1-9]\d{0,9}$/;
const EXPIRES_PATTERN = /^[1-9]\d{0,11}$/;
/** HMAC-SHA256 — 32 байта, в base64url 43 знака */
const SIGNATURE_PATTERN = /^[\w-]{43}$/;

/** Поля адреса, как пришли в запросе: строки запроса могут быть чем угодно */
export interface MediaUrlFields {
  fileId: string;
  projectId: unknown;
  expires: unknown;
  signature: unknown;
}

/**
 * Ключ подписи выводится из ключа шифрования, как секрет webhook служебного
 * бота: отдельная переменная не нужна, а метка не даёт подписи совпасть с ним.
 */
function signingKey(): Buffer {
  return createHmac('sha256', env.TOKEN_ENCRYPTION_KEY).update('media-url').digest();
}

function sign(fileId: string, projectId: number, expires: number): Buffer {
  return createHmac('sha256', signingKey())
    .update(`${fileId}|${String(projectId)}|${String(expires)}`)
    .digest();
}

/** Подписанный адрес файла проекта со сроком MEDIA_URL_TTL_SECONDS от now */
export function signMediaPath(fileId: string, projectId: number, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + MEDIA_URL_TTL_SECONDS;
  const signature = sign(fileId, projectId, expires).toString('base64url');
  return `/api/media/${encodeURIComponent(fileId)}?p=${String(projectId)}&e=${String(expires)}&s=${signature}`;
}

function parseProjectId(value: unknown): number | null {
  if (typeof value !== 'string' || !PROJECT_ID_PATTERN.test(value)) {
    return null;
  }
  const id = Number(value);
  return id <= MAX_PROJECT_ID ? id : null;
}

/**
 * Проект подписанного адреса; null — подпись неверна, срок вышел или поля
 * искажены. Подпись сравнивается за постоянное время.
 */
export function verifyMediaUrl(fields: MediaUrlFields, now = Date.now()): number | null {
  const projectId = parseProjectId(fields.projectId);
  const { expires, signature } = fields;
  if (
    projectId === null ||
    typeof expires !== 'string' ||
    !EXPIRES_PATTERN.test(expires) ||
    typeof signature !== 'string' ||
    !SIGNATURE_PATTERN.test(signature)
  ) {
    return null;
  }
  const expiresAt = Number(expires);
  if (expiresAt * 1000 <= now) {
    return null;
  }
  const expected = sign(fields.fileId, projectId, expiresAt);
  const given = Buffer.from(signature, 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected) ? projectId : null;
}
