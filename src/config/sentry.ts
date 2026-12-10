import * as Sentry from '@sentry/node';
import { env } from './env.js';
import { redactSecrets } from '../utils/redact.js';

const packageVersion = '0.1.0';

let sentryInitialized = false;

/**
 * Части события, где бывает текст ошибок и адреса запросов: в них вычищаются
 * токены ботов (ошибки сети grammy и хлебные крошки исходящих запросов несут
 * адрес Bot API с токеном; у трассировки адрес с токеном — в имени
 * transaction, в описании и data каждого span). Служебные части события SDK
 * не трогаем — кроме заголовка трассировки, см. redactTraceHeader.
 */
const EVENT_PARTS_WITH_TEXT = [
  'transaction',
  'spans',
  'message',
  'logentry',
  'exception',
  'breadcrumbs',
  'extra',
  'contexts',
  'request',
  'tags',
] as const;

/**
 * Заголовок трассировки (dynamic sampling context) уходит в Sentry в
 * заголовке конверта и несёт имя transaction. Если transaction — сам запрос к
 * Bot API (обновление обработано после ответа webhook), в имени токен.
 */
function redactTraceHeader(event: Sentry.Event): void {
  const header = event.sdkProcessingMetadata?.dynamicSamplingContext as
    | Record<string, unknown>
    | undefined;
  if (typeof header?.transaction === 'string') {
    header.transaction = redactSecrets(header.transaction);
  }
}

/**
 * Заголовки, значение которых — секрет: секрет webhook бота (с ним можно
 * подделывать обновления), cookie сессии виджета, ключи доступа. SDK кладёт
 * заголовки входящего запроса в request события и в data span
 * (http.request.header.<имя через _>); очередь обновлений наследует область
 * запроса, поэтому они попадают и в события её обработки.
 */
const SECRET_HEADERS = new Set([
  'x-telegram-bot-api-secret-token',
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
]);

/** Заголовок в data span: http.request.header.x_api_key, http.response.header.set_cookie */
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.(.+)$/;

function isSecretHeader(name: string): boolean {
  return SECRET_HEADERS.has(name.toLowerCase().replace(/_/g, '-'));
}

function dropKeys(record: Record<string, unknown> | undefined, isSecret: (key: string) => boolean) {
  for (const key of Object.keys(record ?? {})) {
    if (isSecret(key)) {
      delete record?.[key];
    }
  }
}

function isSecretHeaderAttribute(key: string): boolean {
  const name = HEADER_ATTRIBUTE.exec(key)?.[1];
  return name !== undefined && isSecretHeader(name);
}

/** data span или контекста трассировки — без заголовков-секретов */
function dropSecretHeaderAttributes<T extends { data?: Record<string, unknown> }>(span: T): T {
  dropKeys(span.data, isSecretHeaderAttribute);
  return span;
}

function dropSecretHeaders(event: Sentry.Event): void {
  if (event.request) {
    delete event.request.cookies;
    // Тело запроса — личные данные посетителя (текст, имя, телефон): вторая линия
    // после выключенного сбора тела в httpIntegration
    delete event.request.data;
    dropKeys(event.request.headers, isSecretHeader);
  }
  if (event.contexts?.trace) {
    dropSecretHeaderAttributes(event.contexts.trace);
  }
  event.spans?.forEach(dropSecretHeaderAttributes);
}

function redactEvent<T extends Sentry.Event>(event: T): T {
  for (const part of EVENT_PARTS_WITH_TEXT) {
    if (event[part] !== undefined) {
      Object.assign(event, { [part]: redactSecrets(event[part]) });
    }
  }
  redactTraceHeader(event);
  dropSecretHeaders(event);
  return event;
}

if (env.SENTRY_DSN) {
  try {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.NODE_ENV,
      release: `telegram-support-bot@${packageVersion}`,
      tracesSampleRate: env.NODE_ENV === 'production' ? 0.1 : 1.0,
      // Тело входящего запроса (обновление Telegram: текст, имя и телефон посетителя) не собираем
      integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: 'none' })],
      beforeSend(event) {
        if (event.extra) {
          delete event.extra.phone;
          delete event.extra.tgPhone;
        }
        return redactEvent(event);
      },
      beforeSendTransaction(event) {
        return redactEvent(event);
      },
      // Вторая линия: каждый span трассировки — до того, как попадёт в transaction
      beforeSendSpan(span) {
        return dropSecretHeaderAttributes(redactSecrets(span));
      },
      beforeBreadcrumb(breadcrumb) {
        return redactSecrets(breadcrumb);
      },
    });
    sentryInitialized = true;
  } catch (error) {
    console.error('Failed to initialize Sentry:', error);
  }
}

export function captureError(error: unknown, context?: Record<string, unknown>): void {
  if (!sentryInitialized) {
    return;
  }

  try {
    Sentry.withScope((scope) => {
      if (context) {
        Object.entries(context).forEach(([key, value]) => {
          if (key !== 'phone' && key !== 'tgPhone') {
            scope.setExtra(key, value);
          }
        });
      }
      Sentry.captureException(error);
    });
  } catch {
    // Sentry error should never interrupt main flow
  }
}

export function setUserContext(userId: string, extra?: Record<string, unknown>): void {
  if (!sentryInitialized) {
    return;
  }

  try {
    Sentry.setUser({ id: userId });
    if (extra) {
      Object.entries(extra).forEach(([key, value]) => {
        if (key !== 'phone' && key !== 'tgPhone') {
          Sentry.setExtra(key, value);
        }
      });
    }
  } catch {
    // Sentry error should never interrupt main flow
  }
}

export function addBreadcrumb(
  category: string,
  message: string,
  level: Sentry.SeverityLevel = 'info',
  data?: Record<string, unknown>
): void {
  if (!sentryInitialized) {
    return;
  }

  try {
    const breadcrumb: Sentry.Breadcrumb = {
      category,
      message,
      level,
    };

    if (data) {
      breadcrumb.data = Object.fromEntries(
        Object.entries(data).filter(([key]) => key !== 'phone' && key !== 'tgPhone')
      );
    }

    Sentry.addBreadcrumb(breadcrumb);
  } catch {
    // Sentry error should never interrupt main flow
  }
}

export function captureMessage(
  message: string,
  level: Sentry.SeverityLevel = 'error',
  context?: Record<string, unknown>,
  tags?: Record<string, string>
): void {
  if (!sentryInitialized) {
    return;
  }

  try {
    Sentry.withScope((scope) => {
      if (tags) {
        Object.entries(tags).forEach(([key, value]) => {
          scope.setTag(key, value);
        });
      }
      if (context) {
        Object.entries(context).forEach(([key, value]) => {
          if (key !== 'phone' && key !== 'tgPhone') {
            scope.setExtra(key, value);
          }
        });
      }
      scope.setLevel(level);
      Sentry.captureMessage(message);
    });
  } catch {
    // Sentry error should never interrupt main flow
  }
}

export type { SeverityLevel } from '@sentry/node';
