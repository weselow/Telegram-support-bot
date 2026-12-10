import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Update } from 'grammy/types';
import { enqueueUpdate, findWebhookTarget, WEBHOOK_PATH } from '../../bot/bot-registry.js';
import {
  enqueueServiceUpdate,
  isServiceWebhookOpen,
  SERVICE_WEBHOOK_PATH,
  serviceWebhookSecret,
} from '../../bot/service-bot.js';
import type { EnqueueOutcome } from '../../bot/update-queue.js';
import { logger } from '../../utils/logger.js';

/** Заголовок, в котором Telegram присылает секрет, заданный при установке webhook */
const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

/** Номер связки — uuid; иное отклоняется сразу и в журнал не пишется */
const CONNECTION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface WebhookRequest {
  Params: { connectionId: string };
  Body: unknown;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Сравнение секрета за постоянное время; одинаковая длина — через хеш */
function isExpectedSecret(received: unknown, expected: string): boolean {
  return typeof received === 'string' && timingSafeEqual(digest(received), digest(expected));
}

function isUpdate(body: unknown): body is Update {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { update_id?: unknown }).update_id === 'number'
  );
}

/**
 * Проверка отправителя — до разбора тела: без верного секрета сервер не
 * читает присланное. Неизвестная связка и неверный секрет отклоняются
 * одинаково — 401 без подробностей, чтобы снаружи нельзя было узнать, какие
 * связки существуют. Секрет в журнал не пишется.
 */
function isAllowedSender(request: FastifyRequest<WebhookRequest>): boolean {
  const { connectionId } = request.params;
  if (!CONNECTION_ID_PATTERN.test(connectionId)) {
    logger.warn('Webhook for malformed connection id rejected');
    return false;
  }
  const target = findWebhookTarget(connectionId);
  if (!target) {
    logger.warn({ connectionId }, 'Webhook for unknown connection rejected');
    return false;
  }
  if (!isExpectedSecret(request.headers[SECRET_HEADER], target.webhookSecret)) {
    logger.warn(
      { connectionId, projectId: target.projectId },
      'Webhook with wrong secret rejected'
    );
    return false;
  }
  return true;
}

/** Исход приёма — ответ Telegram: 200 принято, 503 — пусть повторит позже */
function replyCode(outcome: EnqueueOutcome, context: Record<string, unknown>): 200 | 503 {
  if (outcome === 'queued') {
    return 200;
  }
  // Бот остановлен между проверкой и приёмом или его очередь полна (о ней
  // предупреждает очередь) — 503, Telegram повторит позже
  if (outcome === 'stopped') {
    logger.warn(context, 'Webhook update arrived while bots are stopping');
  }
  return 503;
}

/**
 * Приём обновлений служебного бота — так же, как ботов проектов: секрет до
 * разбора тела, 401 без подробностей, обработка в очереди.
 */
function serviceWebhookRoute(fastify: FastifyInstance): void {
  fastify.post(
    SERVICE_WEBHOOK_PATH,
    {
      onRequest: (request, reply, done) => {
        if (
          isServiceWebhookOpen() &&
          isExpectedSecret(request.headers[SECRET_HEADER], serviceWebhookSecret())
        ) {
          done();
          return;
        }
        logger.warn('Service bot webhook rejected');
        void reply.code(401).send();
      },
    },
    async (request, reply) => {
      if (!isUpdate(request.body)) {
        logger.warn({ bot: 'service' }, 'Webhook body is not an update');
        return reply.code(400).send();
      }
      return reply.code(replyCode(enqueueServiceUpdate(request.body), { bot: 'service' })).send();
    }
  );
}

/**
 * Приём обновлений ботов проектов. Обновление ставится в очередь своего бота,
 * Telegram сразу получает 200: обработка и её ошибки — дело очереди
 * (bot-registry.ts), повторно Telegram ничего не присылает.
 */
export function telegramWebhookRoute(fastify: FastifyInstance): void {
  fastify.post<WebhookRequest>(
    `${WEBHOOK_PATH}:connectionId`,
    {
      onRequest: (request, reply, done) => {
        if (isAllowedSender(request)) {
          done();
          return;
        }
        void reply.code(401).send();
      },
    },
    async (request, reply) => {
      const { connectionId } = request.params;
      if (!isUpdate(request.body)) {
        logger.warn({ connectionId }, 'Webhook body is not an update');
        return reply.code(400).send();
      }
      const outcome = enqueueUpdate(connectionId, request.body);
      return reply.code(replyCode(outcome, { connectionId })).send();
    }
  );
  serviceWebhookRoute(fastify);
}
