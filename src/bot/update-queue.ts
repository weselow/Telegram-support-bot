import { BotError, type Bot, type Context } from 'grammy';
import type { Update } from 'grammy/types';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';
import { telegramErrorFields, type BotLogContext } from './telegram-calls.js';

/**
 * Предел ожидающих обновлений в очереди бота. Сверх него — 503: лишнее
 * подержит Telegram и пришлёт позже, а не память процесса, где оно пропало бы
 * при перезапуске.
 */
const QUEUE_LIMIT = 1000;

/**
 * Сколько при остановке ждать, пока боты доработают принятые обновления.
 * Меньше 10 с — срока, после которого docker stop убивает процесс: иначе
 * предупреждение о брошенных обновлениях не успело бы попасть в журнал.
 */
const DRAIN_TIMEOUT_MS = 8_000;

/**
 * Очередь принятых по webhook обновлений бота: обрабатываются по одному, в
 * порядке прихода, как при опросе, — сообщения ложатся в тему по порядку, а
 * правка не обгоняет исходное сообщение. Порядок прихода совпадает с порядком
 * Telegram благодаря WEBHOOK_MAX_CONNECTIONS.
 */
export interface UpdateQueue {
  tail: Promise<void>;
  pending: number;
}

/** Бот с очередью обновлений; context — поля журнала, по которым видно, чей он */
export interface QueuedBot<C extends Context = Context> {
  bot: Bot<C>;
  context: BotLogContext;
  queue: UpdateQueue;
}

/** Исход приёма обновления: в очереди; очередь полна; бот не запущен или приложение опрашивает */
export type EnqueueOutcome = 'queued' | 'full' | 'stopped';

export function createUpdateQueue(): UpdateQueue {
  return { tail: Promise.resolve(), pending: 0 };
}

/**
 * Ошибка обработки обновления — в тот же разбор, что и при опросе: обработчик
 * bot.catch. Если и он отказал, ошибка уходит в журнал и Sentry отсюда. В
 * журнал идёт исходная ошибка, не BotError: в той лежит контекст с токеном бота.
 */
function isBotError<C extends Context>(error: unknown): error is BotError<C> {
  return error instanceof BotError;
}

async function reportUpdateError<C extends Context>(
  target: QueuedBot<C>,
  update: Update,
  error: unknown
) {
  let failure = error;
  if (isBotError<C>(failure)) {
    try {
      await target.bot.errorHandler(failure);
      return;
    } catch (handlerFailure) {
      failure = handlerFailure;
    }
  }
  const cause = isBotError(failure) ? failure.error : failure;
  const context = { ...target.context, updateId: update.update_id };
  logger.error({ ...context, ...telegramErrorFields(cause) }, 'Could not handle webhook update');
  captureError(cause, { action: 'handleWebhookUpdate', ...context });
}

async function handleQueuedUpdate<C extends Context>(
  target: QueuedBot<C>,
  update: Update
): Promise<void> {
  const startedAt = Date.now();
  try {
    await target.bot.handleUpdate(update);
    logger.info(
      { ...target.context, updateId: update.update_id, duration_ms: Date.now() - startedAt },
      'Webhook update handled'
    );
  } catch (error) {
    await reportUpdateError(target, update, error);
  }
}

/**
 * Ставит обновление в очередь бота. Отказ обработки до вызывающего не доходит:
 * он разбирается в очереди, а очередь идёт дальше при любой ошибке — звено
 * цепочки не может отказать. Последний рубеж — отказал сам разбор ошибки
 * (например, журнал): в журнал писать уже нельзя, только в Sentry.
 */
export function enqueueUpdate<C extends Context>(
  target: QueuedBot<C>,
  update: Update
): 'queued' | 'full' {
  const queue = target.queue;
  if (queue.pending >= QUEUE_LIMIT) {
    logger.warn(
      { ...target.context, pending: queue.pending },
      'Webhook queue is full, update refused'
    );
    return 'full';
  }
  queue.pending += 1;
  queue.tail = queue.tail
    .then(() => handleQueuedUpdate(target, update))
    .catch((error: unknown) => {
      captureError(error, {
        action: 'webhookQueue',
        ...target.context,
        updateId: update.update_id,
      });
    })
    .finally(() => {
      queue.pending -= 1;
    });
  return 'queued';
}

/**
 * Ждёт, пока очереди доработают принятые обновления, не дольше срока.
 * Возвращает число брошенных обновлений: 0 — очереди опустели до срока.
 */
export async function drainQueues(queues: UpdateQueue[]): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, DRAIN_TIMEOUT_MS);
  });
  const drained = Promise.all(queues.map((queue) => queue.tail)).then(() => true);
  try {
    if (await Promise.race([drained, deadline])) {
      return 0;
    }
    return queues.reduce((sum, queue) => sum + queue.pending, 0);
  } finally {
    clearTimeout(timer);
  }
}
