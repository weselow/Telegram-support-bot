import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { webhookCallback, type Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { findWebhookTarget, WEBHOOK_PATH, type ProjectBot } from '../../bot/bot-registry.js';
import { logger } from '../../utils/logger.js';

/** Заголовок, в котором Telegram присылает секрет, заданный при установке webhook */
const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/**
 * Сколько ждать обработку обновления до ответа Telegram. Дольше — ответить
 * сразу и доработать в фоне: без ответа Telegram прислал бы то же обновление
 * ещё раз, и сообщение посетителя ушло бы в тему дважды.
 */
const UPDATE_TIMEOUT_MS = 10_000;

interface WebhookRequest {
  Params: { connectionId: string };
  Body: Update;
}

type WebhookHandler = (
  request: FastifyRequest<WebhookRequest>,
  reply: FastifyReply
) => Promise<unknown>;

const handlers = new WeakMap<Bot, WebhookHandler>();

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Сравнение секрета за постоянное время. grammy сравнивает его обычным !==,
 * поэтому проверка здесь, до него; одинаковая длина — через хеш.
 */
function isExpectedSecret(received: unknown, expected: string): boolean {
  return typeof received === 'string' && timingSafeEqual(digest(received), digest(expected));
}

/** Один обработчик grammy на экземпляр бота: он помнит, что бот уже готов */
function handlerFor(target: ProjectBot): WebhookHandler {
  const existing = handlers.get(target.bot);
  if (existing) {
    return existing;
  }
  const created: WebhookHandler = webhookCallback(target.bot, 'fastify', {
    secretToken: target.webhookSecret,
    timeoutMilliseconds: UPDATE_TIMEOUT_MS,
    onTimeout: () => {
      logger.warn(
        { projectId: target.projectId, connectionId: target.connectionId },
        'Update is still being handled, answered Telegram before it finished'
      );
    },
  });
  handlers.set(target.bot, created);
  return created;
}

/**
 * Приём обновлений ботов проектов. Неизвестная связка и неверный секрет
 * отклоняются одинаково — 401 без подробностей, чтобы снаружи нельзя было
 * узнать, какие связки существуют. Секрет в журнал не пишется.
 */
export function telegramWebhookRoute(fastify: FastifyInstance): void {
  fastify.post<WebhookRequest>(`${WEBHOOK_PATH}:connectionId`, async (request, reply) => {
    const { connectionId } = request.params;
    const target = findWebhookTarget(connectionId);
    if (!target) {
      logger.warn({ connectionId }, 'Webhook for unknown connection rejected');
      return reply.code(401).send();
    }
    if (!isExpectedSecret(request.headers[SECRET_HEADER], target.webhookSecret)) {
      logger.warn(
        { connectionId, projectId: target.projectId },
        'Webhook with wrong secret rejected'
      );
      return reply.code(401).send();
    }

    const startedAt = Date.now();
    await handlerFor(target)(request, reply);
    logger.info(
      {
        connectionId,
        projectId: target.projectId,
        updateId: request.body.update_id,
        duration_ms: Date.now() - startedAt,
      },
      'Webhook update handled'
    );
    return reply;
  });
}
