/**
 * Шифрование токенов ботов для хранения в базе: AES-256-GCM из node:crypto.
 *
 * Сохранённая строка — v1:<iv>:<tag>:<шифртекст>, части в base64. Версия впереди
 * нужна, чтобы когда-нибудь сменить алгоритм или ключ, не гадая по виду строки,
 * чем она зашифрована. iv — 12 случайных байт на каждое шифрование: один токен,
 * зашифрованный дважды, даёт разные строки, и повтор iv при одном ключе исключён.
 *
 * GCM проверяет целостность: неверный ключ или испорченная строка дают
 * исключение, а не мусор вместо токена. Шифр привязан к месту хранения
 * (context — дополнительные данные GCM, в строку не записываются): токен,
 * переставленный в базе в чужую запись, её контекстом не расшифруется.
 *
 * Ни ключ, ни токен, ни сама сохранённая строка в текст ошибки не попадают —
 * ошибка может уйти в журнал и в Sentry.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { ENCRYPTION_KEY_BYTES, decodeEncryptionKey, decodeStrictBase64 } from './encryption-key.js';

const ALGORITHM = 'aes-256-gcm';
const FORMAT_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PART_SEPARATOR = ':';

const DAMAGED_VALUE_ERROR = 'Token decryption failed: wrong key or damaged value';

function decodeKey(base64Key: string): Buffer {
  const key = decodeEncryptionKey(base64Key);
  if (!key) {
    throw new Error(
      `TOKEN_ENCRYPTION_KEY must be ${String(ENCRYPTION_KEY_BYTES)} bytes encoded in base64`
    );
  }
  return key;
}

/** Контекст обязателен: шифр без привязки к месту хранения можно переставить в чужую запись */
function contextBytes(context: string): Buffer {
  if (context.length === 0) {
    throw new Error('Token encryption context must not be empty');
  }
  return Buffer.from(context, 'utf8');
}

/**
 * Зашифровать токен для записи в базу. context — место хранения (например
 * telegram_connection:<номер проекта>), при расшифровке нужен тот же.
 * Ключ по умолчанию — TOKEN_ENCRYPTION_KEY.
 */
export function encryptToken(
  token: string,
  context: string,
  base64Key: string = env.TOKEN_ENCRYPTION_KEY
): string {
  if (token.length === 0) {
    throw new Error('Refusing to encrypt an empty token');
  }

  const key = decodeKey(base64Key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(contextBytes(context));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(PART_SEPARATOR);
}

interface StoredParts {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/** Разобрать сохранённую строку на части; любое несоответствие формату — исключение */
function parseStored(stored: string): StoredParts {
  const parts = stored.split(PART_SEPARATOR);
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new Error('Token decryption failed: unknown stored format');
  }

  const [iv, tag, ciphertext] = parts.slice(1).map(decodeStrictBase64);
  if (iv?.length !== IV_BYTES || tag?.length !== TAG_BYTES || !ciphertext) {
    throw new Error(DAMAGED_VALUE_ERROR);
  }
  return { iv, tag, ciphertext };
}

/**
 * Расшифровать токен из базы. Неверный ключ, чужой context или испорченная
 * строка — исключение.
 */
export function decryptToken(
  stored: string,
  context: string,
  base64Key: string = env.TOKEN_ENCRYPTION_KEY
): string {
  const key = decodeKey(base64Key);
  const aad = contextBytes(context);
  const { iv, tag, ciphertext } = parseStored(stored);

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);

  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Ошибка node:crypto ничего не добавляет («unable to authenticate data»),
    // а своя не тащит за собой ни одной части ключа или строки
    throw new Error(DAMAGED_VALUE_ERROR);
  }
}
