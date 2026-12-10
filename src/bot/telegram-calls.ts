import { API_CONSTANTS, GrammyError, HttpError, type Api, type Bot, type Context } from 'grammy';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';

/**
 * Общее для всех ботов приложения — ботов проектов (bot-registry.ts) и
 * служебного бота (service-bot.ts): вызовы Telegram со сроком, установка
 * webhook, опрос и безопасная запись ошибок Telegram в журнал.
 */

/** Поля журнала, по которым видно, чей это бот */
export type BotLogContext = object;

/** Те же типы обновлений, что Telegram присылает по умолчанию и при опросе */
export const ALLOWED_UPDATES = API_CONSTANTS.DEFAULT_UPDATE_TYPES;

/**
 * Telegram шлёт обновления бота по одному соединению: следующее — только после
 * ответа на предыдущее. Так очередь бота идёт в порядке Telegram, а ответ у нас
 * мгновенный (обработка — в очереди), и скорость почти не страдает.
 */
export const WEBHOOK_MAX_CONNECTIONS = 1;

/** Срок вызовов Telegram при запуске (getMe, getWebhookInfo, setWebhook): дольше — недоступен */
const STARTUP_CALL_TIMEOUT_MS = 15_000;

/** Сигнал отмены в том виде, в каком его принимают методы Api grammy */
type ApiSignal = Parameters<Api['getMe']>[0];

/** Код системной ошибки сети (ECONNREFUSED и т. п.) из ошибки fetch внутри HttpError */
function networkErrorCode(inner: unknown): string | undefined {
  if (typeof inner === 'object' && inner !== null && 'code' in inner) {
    return typeof inner.code === 'string' ? inner.code : undefined;
  }
  return undefined;
}

/**
 * Ошибка для журнала — только безопасные поля. У HttpError внутри лежит ошибка
 * fetch, чей текст содержит адрес запроса с токеном бота: в журнал идут лишь
 * текст самой HttpError и код системной ошибки. У GrammyError — текст и код
 * Telegram, без присланного запроса. Прочее — как есть: его чистит сериализатор
 * журнала (utils/logger.ts).
 */
export function telegramErrorFields(error: unknown): Record<string, unknown> {
  if (error instanceof HttpError) {
    const code = networkErrorCode(error.error);
    return code === undefined ? { error: error.message } : { error: error.message, code };
  }
  if (error instanceof GrammyError) {
    return { error: error.message, code: error.error_code };
  }
  return { error };
}

/**
 * Вызов Telegram со сроком: по его истечении запрос отменяется и отказывает
 * ошибкой HttpError. Типы grammy описывают сигнал старой библиотекой
 * abort-controller; встроенный сигнал Node подходит ему по делу, но не по типу.
 */
export async function withDeadline<T>(call: (signal: ApiSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, STARTUP_CALL_TIMEOUT_MS);
  try {
    return await call(controller.signal as unknown as ApiSignal);
  } finally {
    clearTimeout(timer);
  }
}

/** Telegram не присылает allowed_updates, если подписка по умолчанию */
function hasAllowedUpdates(current: readonly string[] | undefined): boolean {
  const subscribed: readonly string[] = current ?? ALLOWED_UPDATES;
  return (
    subscribed.length === ALLOWED_UPDATES.length &&
    ALLOWED_UPDATES.every((type) => subscribed.includes(type))
  );
}

/** Наш ли webhook: тот же адрес, подписка и доставка по одному соединению */
function isOurWebhook(info: Awaited<ReturnType<Api['getWebhookInfo']>>, url: string): boolean {
  return (
    info.url === url &&
    hasAllowedUpdates(info.allowed_updates) &&
    info.max_connections === WEBHOOK_MAX_CONNECTIONS
  );
}

export interface WebhookTarget {
  url: string;
  secret: string;
}

/**
 * Ставит webhook бота, если он ещё не наш. Секрет Telegram назад не отдаёт,
 * поэтому сверяются адрес, подписка и число соединений: секрет у адреса
 * постоянный, и тот же адрес значит, что webhook ставили мы и с этим секретом.
 */
export async function setWebhookIfChanged<C extends Context>(
  bot: Bot<C>,
  target: WebhookTarget,
  context: BotLogContext
): Promise<void> {
  const info = await withDeadline((signal) => bot.api.getWebhookInfo(signal));
  if (isOurWebhook(info, target.url)) {
    logger.info(context, 'Webhook already set');
    return;
  }
  await setWebhook(bot, target);
  logger.info({ ...context, replaced: info.url !== '' }, 'Webhook set');
}

/** Ставит webhook без сверки с тем, что стоит сейчас: так меняется и секрет */
export async function setWebhook<C extends Context>(bot: Bot<C>, target: WebhookTarget): Promise<void> {
  await withDeadline((signal) =>
    bot.api.setWebhook(
      target.url,
      {
        secret_token: target.secret,
        allowed_updates: ALLOWED_UPDATES,
        max_connections: WEBHOOK_MAX_CONNECTIONS,
      },
      signal
    )
  );
}

/** Опрос Telegram — режим локальной разработки; отказ опроса — в журнал и Sentry */
export function startPolling<C extends Context>(bot: Bot<C>, context: BotLogContext): void {
  bot
    .start({
      onStart: (info) => {
        logger.info({ ...context, username: info.username }, 'Polling for updates');
      },
    })
    .catch((error: unknown) => {
      logger.error({ ...context, ...telegramErrorFields(error) }, 'Polling stopped with an error');
      captureError(error, { action: 'botPolling', ...context });
    });
}
