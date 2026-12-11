import { Bot, GrammyError } from 'grammy';
import type { Update } from 'grammy/types';
import type { TelegramConnection } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { captureError } from '../config/sentry.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import type { SupportDesk } from '../services/support-desk.js';
import { recordTelegramFailure } from '../services/project-event.service.js';
import { logger } from '../utils/logger.js';
import { registerHandlers } from './bot.js';
import type { BotContext, ProjectScope } from './context.js';
import {
  setWebhookIfChanged,
  startPolling,
  telegramErrorFields,
  withDeadline,
} from './telegram-calls.js';
import {
  createUpdateQueue,
  drainQueues,
  enqueueUpdate as enqueueToBot,
  type EnqueueOutcome,
  type QueuedBot,
} from './update-queue.js';

export type { EnqueueOutcome } from './update-queue.js';

/** Входной путь webhook; в конце — номер связки (uuid), его не перебрать */
export const WEBHOOK_PATH = '/telegram/webhook/';

/** Ответ getMe, по которому токен отозван: 401 — отозван, 404 — такого токена нет */
const REVOKED_TOKEN_CODES = new Set([401, 404]);

/** Бот проекта, запущенный в этом процессе */
export interface ProjectBot {
  projectId: number;
  connectionId: string;
  webhookSecret: string;
  bot: Bot<BotContext>;
}

interface ConnectionContext {
  projectId: number;
  connectionId: string;
}

type RegisteredBot = ProjectBot &
  QueuedBot<BotContext> & {
    context: ConnectionContext;
    scope: ProjectScope;
    /** Текущая группа поддержки, как у его обработчиков */
    groupId: number | null;
  };

const botsByProject = new Map<number, RegisteredBot>();
const botsByConnection = new Map<string, RegisteredBot>();
/** Остановки ботов, что идут сейчас: второй запрос ждёт ту же, а не уходит сразу */
const stoppingBots = new Map<number, Promise<void>>();

/** Бот проекта; null — проекта нет в реестре (нет связки, токен отозван, бот не запустился) */
export function getProjectBot(projectId: number): Bot<BotContext> | null {
  return botsByProject.get(projectId)?.bot ?? null;
}

/**
 * Стол поддержки проекта для вызовов вне обработчиков — веб-чата и фоновых задач.
 * null — бот проекта не запущен или у проекта нет группы поддержки.
 */
export function getSupportDesk(projectId: number): SupportDesk | null {
  const entry = botsByProject.get(projectId);
  if (!entry || entry.groupId === null) {
    return null;
  }
  return { api: entry.bot.api, projectId, groupId: entry.groupId };
}

/** Новая группа сразу видна обработчикам и сервисам запущенного бота. */
export function setProjectGroup(projectId: number, groupId: number): void {
  const entry = requireProjectBot(projectId);
  entry.scope.groupId = groupId;
  entry.groupId = groupId;
}

/**
 * Бот, которому адресован webhook. null — связка не запущена или приложение
 * работает опросом: тогда обновления по webhook не принимаются вовсе.
 */
export function findWebhookTarget(connectionId: string): ProjectBot | null {
  if (env.BOT_UPDATES_MODE !== 'webhook') {
    return null;
  }
  return botsByConnection.get(connectionId) ?? null;
}

function connectionContext(connection: TelegramConnection): ConnectionContext {
  return { projectId: connection.projectId, connectionId: connection.id };
}

/**
 * Проект бота для его обработчиков. Номер группы Telegram помещается в number
 * без потерь (до 52 значащих бит). После привязки scope обновляется на ходу.
 */
function projectScope(connection: TelegramConnection): ProjectScope {
  return {
    ...connectionContext(connection),
    groupId: connection.groupId === null ? null : Number(connection.groupId),
  };
}

function requireProjectBot(projectId: number): RegisteredBot {
  const entry = botsByProject.get(projectId);
  if (!entry) {
    throw new Error(`Bot of project ${String(projectId)} is not running`);
  }
  return entry;
}

async function readToken(context: ConnectionContext): Promise<string | null> {
  try {
    const token = await telegramConnectionRepository.getBotToken(context.projectId);
    if (token === null) {
      logger.warn(context, 'Connection disappeared before its bot started');
    }
    return token;
  } catch (error) {
    logger.error({ ...context, error }, 'Could not read bot token, bot not started');
    captureError(error, { action: 'readBotToken', ...context });
    return null;
  }
}

async function markTokenRevoked(context: ConnectionContext): Promise<void> {
  try {
    await telegramConnectionRepository.update(context.projectId, { status: 'TOKEN_REVOKED' });
  } catch (error) {
    logger.error({ ...context, error }, 'Could not mark bot token as revoked');
    captureError(error, { action: 'markTokenRevoked', ...context });
  }
}

/**
 * Отказ getMe. Отозванный токен — забота владельца, а не поломка: состояние
 * связки и предупреждение. Сеть и ошибки Telegram на его стороне ничего не
 * говорят о токене — связку не трогаем, бот пропущен до следующего запуска.
 */
async function handleInitFailure(error: unknown, context: ConnectionContext): Promise<void> {
  if (error instanceof GrammyError && REVOKED_TOKEN_CODES.has(error.error_code)) {
    logger.warn({ ...context, code: error.error_code }, 'Bot token revoked, bot not started');
    await markTokenRevoked(context);
    await recordTelegramFailure(context.projectId, error, 'group');
    return;
  }
  logger.error(
    { ...context, ...telegramErrorFields(error) },
    'Could not reach Telegram, bot not started'
  );
  captureError(error, { action: 'startProjectBot', ...context });
}

async function launchBot(connection: TelegramConnection): Promise<ProjectBot | null> {
  const context = connectionContext(connection);
  const token = await readToken(context);
  if (token === null) {
    return null;
  }

  const instance = new Bot<BotContext>(token);
  const startedAt = Date.now();
  try {
    // Не instance.init(): он повторяет сетевые ошибки без предела, и запуск
    // повис бы на одном недоступном боте
    instance.botInfo = await withDeadline((signal) => instance.api.getMe(signal));
  } catch (error) {
    await handleInitFailure(error, context);
    return null;
  }
  const scope = projectScope(connection);
  registerHandlers(instance, scope);

  const entry: RegisteredBot = {
    ...context,
    context,
    scope,
    groupId: scope.groupId,
    webhookSecret: connection.webhookSecret,
    bot: instance,
    queue: createUpdateQueue(),
  };
  botsByProject.set(entry.projectId, entry);
  botsByConnection.set(entry.connectionId, entry);
  logger.info(
    { ...context, username: instance.botInfo.username, duration_ms: Date.now() - startedAt },
    'Project bot ready'
  );
  return entry;
}

function webhookUrl(connectionId: string): string {
  return `https://${env.SUPPORT_DOMAIN ?? ''}${WEBHOOK_PATH}${connectionId}`;
}

/**
 * Ставит webhook бота проекта, если он ещё не наш. Адрес содержит номер
 * связки, а секрет у связки задаётся один раз при создании.
 */
export async function ensureWebhook(projectId: number): Promise<void> {
  const entry = requireProjectBot(projectId);
  await setWebhookIfChanged(
    entry.bot,
    { url: webhookUrl(entry.connectionId), secret: entry.webhookSecret },
    entry.context
  );
}

/**
 * Снимает webhook остановленного бота. Отказ (токен отозван, сеть) — warn:
 * проект всё равно удаляется, а снять webhook отозванного токена нельзя.
 */
async function removeWebhook(entry: RegisteredBot): Promise<void> {
  try {
    await withDeadline((signal) => entry.bot.api.deleteWebhook(undefined, signal));
    logger.info(entry.context, 'Webhook removed');
  } catch (error) {
    logger.warn(
      { ...entry.context, ...telegramErrorFields(error) },
      'Could not remove webhook of the stopped bot'
    );
  }
}

/**
 * Останавливает бота проекта — при удалении проекта: убирает его из реестра
 * (новые обновления по webhook больше не принимаются), ждёт, пока очередь
 * доработает принятые, останавливает опрос и снимает webhook. Бот не
 * запущен — ничего не делает: повтор безвреден. Остановка уже идёт — ждёт
 * её конца: одновременный второй запрос не удалит проект раньше времени.
 */
export async function stopProjectBot(projectId: number): Promise<void> {
  const pending = stoppingBots.get(projectId);
  if (pending) {
    await pending;
    return;
  }
  const entry = botsByProject.get(projectId);
  if (!entry) {
    logger.info({ projectId }, 'Project bot is not running, nothing to stop');
    return;
  }
  const stopping = stopRegisteredBot(entry).finally(() => {
    stoppingBots.delete(projectId);
  });
  stoppingBots.set(projectId, stopping);
  await stopping;
}

async function stopRegisteredBot(entry: RegisteredBot): Promise<void> {
  botsByProject.delete(entry.projectId);
  botsByConnection.delete(entry.connectionId);
  const dropped = await drainQueues([entry.queue]);
  if (dropped > 0) {
    logger.warn(
      { ...entry.context, dropped },
      'Project bot stopped before all updates were handled'
    );
  }
  if (entry.bot.isRunning()) {
    await entry.bot.stop();
  }
  await removeWebhook(entry);
  logger.info(entry.context, 'Project bot stopped');
}

/**
 * Запускает бота проекта заново — после того как владелец сохранил токен в
 * мастере: прежний бот проекта (если был) останавливается, новый читает
 * токен из связки, отвечает на getMe и получает webhook (при опросе — начинает
 * опрос). Исключение — бот не поднялся или webhook не встал; бот, который
 * поднялся без webhook, остаётся в реестре — webhook поставит повтор шага
 * или следующий запуск приложения.
 */
export async function connectProjectBot(projectId: number): Promise<void> {
  await stopProjectBot(projectId);
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection) {
    throw new Error(`Project ${String(projectId)} has no Telegram connection`);
  }
  const entry = await launchBot(connection);
  if (!entry) {
    throw new Error(`Bot of project ${String(projectId)} did not start`);
  }
  if (env.BOT_UPDATES_MODE === 'polling') {
    startPolling(entry.bot, connectionContext(connection));
    return;
  }
  await ensureWebhook(projectId);
}

async function ensureWebhookAtStart(entry: RegisteredBot): Promise<void> {
  try {
    await ensureWebhook(entry.projectId);
  } catch (error) {
    logger.error({ ...entry.context, ...telegramErrorFields(error) }, 'Could not set webhook');
    captureError(error, { action: 'ensureWebhook', ...entry.context });
  }
}

/**
 * Ставит обновление из webhook в очередь бота его связки. Отказ обработки до
 * вызывающего не доходит: он разбирается в очереди (update-queue.ts).
 */
export function enqueueUpdate(connectionId: string, update: Update): EnqueueOutcome {
  const entry = env.BOT_UPDATES_MODE === 'webhook' ? botsByConnection.get(connectionId) : undefined;
  if (!entry) {
    return 'stopped';
  }
  return enqueueToBot(entry, update);
}

/**
 * Запускает ботов всех рабочих связок, параллельно. Бот, который не поднялся,
 * пропускается — процесс живёт ради остальных проектов. Опрос — режим
 * локальной разработки, поэтому только для одного бота: больше связок значит,
 * что опросом запустили базу с чужими ботами, а опрос снимает их webhook.
 * Webhook ставит setWebhooks — после того, как HTTP начнёт слушать.
 */
export async function startBots(): Promise<void> {
  const connections = await telegramConnectionRepository.findStartable();
  const mode = env.BOT_UPDATES_MODE;
  if (mode === 'polling' && connections.length > 1) {
    throw new Error(
      `BOT_UPDATES_MODE=polling serves a single bot, found ${String(connections.length)} connections`
    );
  }

  const started = (await Promise.all(connections.map(launchBot))).filter(
    (entry): entry is ProjectBot => entry !== null
  );
  if (mode === 'polling') {
    for (const entry of started) {
      startPolling(entry.bot, { projectId: entry.projectId, connectionId: entry.connectionId });
    }
  }
  logger.info({ mode, connections: connections.length, started: started.length }, 'Bots started');
}

/**
 * Ставит webhook всем запущенным ботам, параллельно. Звать, когда HTTP уже
 * слушает: Telegram сразу шлёт накопленные обновления, и отказ отложил бы их.
 */
export async function setWebhooks(): Promise<void> {
  if (env.BOT_UPDATES_MODE !== 'webhook') {
    return;
  }
  await Promise.all([...botsByProject.values()].map(ensureWebhookAtStart));
}

/**
 * Звать после остановки HTTP: новых обновлений уже нет. Принятые
 * дорабатываются в пределах срока; опрос останавливается; webhook остаётся —
 * Telegram подержит обновления до запуска.
 */
export async function stopBots(): Promise<void> {
  const entries = [...botsByProject.values()];
  const dropped = await drainQueues(entries.map((entry) => entry.queue));
  if (dropped > 0) {
    logger.warn({ dropped }, 'Stopped before all webhook updates were handled');
  }
  await Promise.all(
    entries.filter((entry) => entry.bot.isRunning()).map((entry) => entry.bot.stop())
  );
  botsByProject.clear();
  botsByConnection.clear();
  logger.info({ stopped: entries.length }, 'Bots stopped');
}

