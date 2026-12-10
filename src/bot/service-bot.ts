import { createHmac } from 'node:crypto';
import { Bot, type BotError } from 'grammy';
import type { Update } from 'grammy/types';
import { env } from '../config/env.js';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';
import {
  LOGIN_DECISION_PATTERN,
  loginDecisionHandler,
  serviceIntroHandler,
  serviceStartHandler,
} from './handlers/service-login.js';
import {
  setWebhook,
  startPolling,
  telegramErrorFields,
  withDeadline,
} from './telegram-calls.js';
import {
  createUpdateQueue,
  drainQueues,
  enqueueUpdate,
  type EnqueueOutcome,
  type QueuedBot,
} from './update-queue.js';

/**
 * Служебный бот сервиса — один на всё приложение, токен в окружении. Через
 * него владельцы входят в админку. Обновления принимает так же, как боты
 * проектов: webhook на свой путь и очередь в памяти либо опрос.
 */

export const SERVICE_WEBHOOK_PATH = '/telegram/service-webhook';

const CONTEXT = { bot: 'service' } as const;

let running: QueuedBot | null = null;

/**
 * Секрет webhook выводится из ключа шифрования: отдельная переменная не
 * нужна, а без ключа его не подделать. base64url — допустимые Telegram знаки.
 */
export function serviceWebhookSecret(): string {
  return createHmac('sha256', env.TOKEN_ENCRYPTION_KEY)
    .update('service-bot-webhook')
    .digest('base64url');
}

/** Служебный бот; null — не запущен (Telegram был недоступен при старте) */
export function getServiceBot(): Bot | null {
  return running?.bot ?? null;
}

/** Ошибка обработчика — в журнал без BotError: в его контексте лежит токен бота */
function handleBotError(error: BotError): void {
  const context = { ...CONTEXT, updateId: error.ctx.update.update_id };
  logger.error({ ...context, ...telegramErrorFields(error.error) }, 'Service bot update failed');
  captureError(error.error, { action: 'serviceBotUpdate', ...context });
}

export function registerServiceHandlers(bot: Bot): void {
  const privateChat = bot.chatType('private');
  privateChat.command('start', serviceStartHandler);
  bot.callbackQuery(LOGIN_DECISION_PATTERN, loginDecisionHandler);
  privateChat.on('message', serviceIntroHandler);
  bot.catch(handleBotError);
}

/**
 * Запуск служебного бота. Telegram недоступен или токен неверен — вход в
 * админку не работает, но приложение живёт ради чатов проектов: ошибка в
 * журнал и Sentry, без падения.
 */
export async function startServiceBot(): Promise<void> {
  const bot = new Bot(env.SERVICE_BOT_TOKEN);
  try {
    bot.botInfo = await withDeadline((signal) => bot.api.getMe(signal));
  } catch (error) {
    logger.error(
      { ...CONTEXT, ...telegramErrorFields(error) },
      'Could not reach Telegram, service bot not started'
    );
    captureError(error, { action: 'startServiceBot', ...CONTEXT });
    return;
  }
  registerServiceHandlers(bot);
  running = { bot, context: CONTEXT, queue: createUpdateQueue() };
  logger.info({ ...CONTEXT, username: bot.botInfo.username }, 'Service bot ready');
  if (env.BOT_UPDATES_MODE === 'polling') {
    startPolling(bot, CONTEXT);
  }
}

/**
 * Ставит webhook служебного бота при каждом запуске; звать, когда HTTP уже
 * слушает. Сверка через getWebhookInfo не годится: Telegram не отдаёт секрет,
 * и после смены TOKEN_ENCRYPTION_KEY остался бы старый — webhook получал бы 401.
 */
export async function setServiceWebhook(): Promise<void> {
  if (env.BOT_UPDATES_MODE !== 'webhook' || !running) {
    return;
  }
  const url = `https://${env.SUPPORT_DOMAIN ?? ''}${SERVICE_WEBHOOK_PATH}`;
  try {
    await setWebhook(running.bot, { url, secret: serviceWebhookSecret() });
    logger.info(CONTEXT, 'Webhook set');
  } catch (error) {
    logger.error({ ...CONTEXT, ...telegramErrorFields(error) }, 'Could not set webhook');
    captureError(error, { action: 'ensureServiceWebhook', ...CONTEXT });
  }
}

/** Принимает ли служебный бот обновления по webhook прямо сейчас */
export function isServiceWebhookOpen(): boolean {
  return env.BOT_UPDATES_MODE === 'webhook' && running !== null;
}

export function enqueueServiceUpdate(update: Update): EnqueueOutcome {
  if (!isServiceWebhookOpen() || !running) {
    return 'stopped';
  }
  return enqueueUpdate(running, update);
}

/** Звать после остановки HTTP: принятые обновления дорабатываются в пределах срока */
export async function stopServiceBot(): Promise<void> {
  const current = running;
  if (!current) {
    return;
  }
  running = null;
  const dropped = await drainQueues([current.queue]);
  if (dropped > 0) {
    logger.warn({ ...CONTEXT, dropped }, 'Stopped before all webhook updates were handled');
  }
  if (current.bot.isRunning()) {
    await current.bot.stop();
  }
  logger.info(CONTEXT, 'Service bot stopped');
}
