import * as Sentry from '@sentry/node';
import { env } from './env.js';
import { redactSecrets } from '../utils/redact.js';

const packageVersion = '0.1.0';

let sentryInitialized = false;

/**
 * Части события, где бывает текст ошибок и адреса запросов: в них вычищаются
 * токены ботов (ошибки сети grammy и хлебные крошки исходящих запросов несут
 * адрес Bot API с токеном). Служебные части события SDK не трогаем.
 */
const EVENT_PARTS_WITH_TEXT = [
  'message',
  'logentry',
  'exception',
  'breadcrumbs',
  'extra',
  'contexts',
  'request',
  'tags',
] as const;

function redactEvent<T extends Sentry.Event>(event: T): T {
  for (const part of EVENT_PARTS_WITH_TEXT) {
    if (event[part] !== undefined) {
      Object.assign(event, { [part]: redactSecrets(event[part]) });
    }
  }
  return event;
}

if (env.SENTRY_DSN) {
  try {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.NODE_ENV,
      release: `telegram-support-bot@${packageVersion}`,
      tracesSampleRate: env.NODE_ENV === 'production' ? 0.1 : 1.0,
      beforeSend(event) {
        if (event.extra) {
          delete event.extra.phone;
          delete event.extra.tgPhone;
        }
        return redactEvent(event);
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
