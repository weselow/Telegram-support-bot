/**
 * Чтение ключа шифрования токенов — единственное место, где решается, годится
 * ли строка в ключ. Им пользуются и проверка окружения при запуске (env.ts), и
 * само шифрование (token-crypto.ts): две копии одной проверки рано или поздно
 * разошлись бы, и ключ, принятый при запуске, отвергался бы при шифровании.
 *
 * Модуль не читает окружение сам — иначе env.ts и он зависели бы друг от друга.
 */

/** Длина ключа AES-256 в байтах */
export const ENCRYPTION_KEY_BYTES = 32;

/**
 * Строгое чтение base64: Buffer.from молча пропускает посторонние знаки, поэтому
 * обратная запись обязана совпасть с исходной. Не совпала или пусто — null.
 */
export function decodeStrictBase64(value: string): Buffer | null {
  const bytes = Buffer.from(value, 'base64');
  return bytes.length > 0 && bytes.toString('base64') === value ? bytes : null;
}

/** Ключ из base64: ровно 32 байта при строгом чтении, иначе null */
export function decodeEncryptionKey(value: string): Buffer | null {
  const key = decodeStrictBase64(value);
  return key?.length === ENCRYPTION_KEY_BYTES ? key : null;
}
