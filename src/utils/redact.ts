/**
 * Вычистка токенов ботов Telegram (и подписей адресов вложений) из того, что
 * уходит в журнал и в Sentry.
 * Токен попадает в текст ошибок вместе с адресом запроса к Bot API
 * (https://api.telegram.org/bot<токен>/getMe): так пишет ошибки fetch, которые
 * grammy кладёт внутрь HttpError. Токены хранятся в базе зашифрованными — в
 * журнале их тем более быть не должно.
 */

const REDACTED = '[redacted]';

/**
 * Токен в адресе Bot API: /bot<номер бота>:<что угодно до конца части адреса>.
 * Адрес бывает закодирован: косая — %2F, двоеточие — %3A; в токене знака «%»
 * не бывает, на нём часть адреса и кончается.
 */
const BOT_URL_TOKEN = /(\/|%2[Ff])bot\d+(?::|%3[Aa])[^/\s?#"'%]+/g;

/**
 * Токен сам по себе: <номер бота, от 5 цифр>:<ровно 35 знаков>. Границы с обеих
 * сторон — чтобы не задеть похожее: sha256:<hex>, <число>:<uuid>, v1:<строка>.
 * Слева разрешено «bot» — токен, приклеенный к нему без косой.
 */
const BARE_TOKEN = /(?:(?<![A-Za-z0-9])|(?<=bot))\d{5,}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g;

/**
 * Подпись адреса вложения (/api/media/<fileId>?p=…&e=…&s=<подпись>, src/utils/media-url.ts):
 * HMAC-SHA256 в base64url — ровно 43 знака. С ней файл открывается сутки, в Sentry
 * (адрес запроса, query_string) ей не место.
 */
const MEDIA_SIGNATURE = /((?:^|[?&])s=)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;

/**
 * Поля, значение которых не пишется никогда: у Api grammy токен лежит в поле
 * token, секрет webhook связки — в webhookSecret и под похожими именами.
 */
const SECRET_KEYS = new Set(['token', 'secret', 'secretToken', 'webhookSecret', 'secret_token']);

/** Глубже не идём: в журнал и Sentry такая вложенность не нужна */
const MAX_DEPTH = 8;

export function redactBotTokens(text: string): string {
  return text
    .replace(BOT_URL_TOKEN, `$1bot${REDACTED}`)
    .replace(BARE_TOKEN, REDACTED)
    .replace(MEDIA_SIGNATURE, `$1${REDACTED}`);
}

function redactEntries(
  value: object,
  target: Record<string, unknown>,
  ancestors: Set<object>
): Record<string, unknown> {
  for (const [key, item] of Object.entries(value)) {
    target[key] = SECRET_KEYS.has(key) ? REDACTED : redactValue(item, ancestors);
  }
  return target;
}

/** Ошибка — простым объектом: message, stack и cause у Error не перечисляются сами */
function redactError(error: Error, ancestors: Set<object>): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    type: error.name,
    message: redactBotTokens(error.message),
  };
  if (error.stack !== undefined) {
    fields.stack = redactBotTokens(error.stack);
  }
  if (error.cause !== undefined) {
    fields.cause = redactValue(error.cause, ancestors);
  }
  return redactEntries(error, fields, ancestors);
}

function redactObject(value: object, ancestors: Set<object>): unknown {
  if (ancestors.has(value) || ancestors.size >= MAX_DEPTH) {
    return '[skipped]';
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item: unknown) => redactValue(item, ancestors));
    }
    if (value instanceof Error) {
      return redactError(value, ancestors);
    }
    return redactEntries(value, {}, ancestors);
  } finally {
    ancestors.delete(value);
  }
}

function redactValue(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value === 'string') {
    return redactBotTokens(value);
  }
  if (typeof value !== 'object' || value === null || value instanceof Date) {
    return value;
  }
  return redactObject(value, ancestors);
}

/**
 * Копия значения, в которой из всех строк вычищены токены ботов. Для данных
 * вида JSON — событий и хлебных крошек Sentry: форма сохраняется.
 */
export function redactSecrets<T>(value: T): T {
  return redactValue(value, new Set()) as T;
}

/**
 * Сериализатор ошибок для pino (поля err и error): ошибка — простым объектом с
 * type, message, stack, cause и своими полями, вложенные ошибки — так же,
 * всё без токенов ботов.
 */
export function serializeError(value: unknown): unknown {
  return redactValue(value, new Set());
}
