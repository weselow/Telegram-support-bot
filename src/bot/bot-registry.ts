import { API_CONSTANTS, Bot, BotError, GrammyError, HttpError, type Api } from 'grammy';
import type { Update } from 'grammy/types';
import type { TelegramConnection } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { captureError } from '../config/sentry.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { logger } from '../utils/logger.js';
import { registerHandlers } from './bot.js';
import type { BotContext, ProjectScope } from './context.js';

/** Входной путь webhook; в конце — номер связки (uuid), его не перебрать */
export const WEBHOOK_PATH = '/telegram/webhook/';

/** Те же типы обновлений, что Telegram присылает по умолчанию и при опросе */
const ALLOWED_UPDATES = API_CONSTANTS.DEFAULT_UPDATE_TYPES;

/** Ответ getMe, по которому токен отозван: 401 — отозван, 404 — такого токена нет */
const REVOKED_TOKEN_CODES = new Set([401, 404]);

/**
 * Telegram шлёт обновления бота по одному соединению: следующее — только после
 * ответа на предыдущее. Так очередь бота идёт в порядке Telegram, а ответ у нас
 * мгновенный (обработка — в очереди), и скорость почти не страдает.
 */
const WEBHOOK_MAX_CONNECTIONS = 1;

/**
 * Предел ожидающих обновлений в очереди бота. Сверх него — 503: лишнее
 * подержит Telegram и пришлёт позже, а не память процесса, где оно пропало бы
 * при перезапуске.
 */
const QUEUE_LIMIT = 1000;

/** Срок вызовов Telegram при запуске (getMe, getWebhookInfo, setWebhook): дольше — недоступен */
const STARTUP_CALL_TIMEOUT_MS = 15_000;

/**
 * Сколько при остановке ждать, пока боты доработают принятые обновления.
 * Меньше 10 с — срока, после которого docker stop убивает процесс: иначе
 * предупреждение о брошенных обновлениях не успело бы попасть в журнал.
 */
const DRAIN_TIMEOUT_MS = 8_000;

/** Сигнал отмены в том виде, в каком его принимают методы Api grammy */
type ApiSignal = Parameters<Api['getMe']>[0];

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

/**
 * Очередь принятых по webhook обновлений бота: обрабатываются по одному, в
 * порядке прихода, как при опросе, — сообщения ложатся в тему по порядку, а
 * правка не обгоняет исходное сообщение. Порядок прихода совпадает с порядком
 * Telegram благодаря WEBHOOK_MAX_CONNECTIONS.
 */
interface UpdateQueue {
  tail: Promise<void>;
  pending: number;
}

interface RegisteredBot extends ProjectBot {
  queue: UpdateQueue;
}

/** Исход приёма обновления: в очереди; очередь полна; связка не запущена или приложение опрашивает */
export type EnqueueOutcome = 'queued' | 'full' | 'stopped';

const botsByProject = new Map<number, RegisteredBot>();
const botsByConnection = new Map<string, RegisteredBot>();

/** Бот проекта; null — проекта нет в реестре (нет связки, токен отозван, бот не запустился) */
export function getProjectBot(projectId: number): Bot<BotContext> | null {
  return botsByProject.get(projectId)?.bot ?? null;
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
 * без потерь (до 52 значащих бит). Группа берётся на момент запуска бота.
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
function telegramErrorFields(error: unknown): Record<string, unknown> {
  if (error instanceof HttpError) {
    const code = networkErrorCode(error.error);
    return code === undefined ? { error: error.message } : { error: error.message, code };
  }
  if (error instanceof GrammyError) {
    return { error: error.message, code: error.error_code };
  }
  return { error };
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
    return;
  }
  logger.error(
    { ...context, ...telegramErrorFields(error) },
    'Could not reach Telegram, bot not started'
  );
  captureError(error, { action: 'startProjectBot', ...context });
}

/**
 * Вызов Telegram со сроком: по его истечении запрос отменяется и отказывает
 * ошибкой HttpError. Типы grammy описывают сигнал старой библиотекой
 * abort-controller; встроенный сигнал Node подходит ему по делу, но не по типу.
 */
async function withDeadline<T>(call: (signal: ApiSignal) => Promise<T>): Promise<T> {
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
  registerHandlers(instance, projectScope(connection));

  const entry: RegisteredBot = {
    ...context,
    webhookSecret: connection.webhookSecret,
    bot: instance,
    queue: { tail: Promise.resolve(), pending: 0 },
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

/** Наш ли webhook: адрес связки, подписка и доставка по одному соединению */
function isOurWebhook(info: Awaited<ReturnType<Api['getWebhookInfo']>>, url: string): boolean {
  return (
    info.url === url &&
    hasAllowedUpdates(info.allowed_updates) &&
    info.max_connections === WEBHOOK_MAX_CONNECTIONS
  );
}

/** Telegram не присылает allowed_updates, если подписка по умолчанию */
function hasAllowedUpdates(current: readonly string[] | undefined): boolean {
  const subscribed: readonly string[] = current ?? ALLOWED_UPDATES;
  return (
    subscribed.length === ALLOWED_UPDATES.length &&
    ALLOWED_UPDATES.every((type) => subscribed.includes(type))
  );
}

/**
 * Ставит webhook бота проекта, если он ещё не наш. Секрет Telegram назад не
 * отдаёт, поэтому сверяются адрес, подписка и число соединений: адрес содержит
 * номер связки, а секрет у связки задаётся один раз при создании — тот же адрес
 * значит, что webhook ставили мы и с этим секретом.
 */
export async function ensureWebhook(projectId: number): Promise<void> {
  const entry = requireProjectBot(projectId);
  const context = { projectId, connectionId: entry.connectionId };
  const url = webhookUrl(entry.connectionId);
  const info = await withDeadline((signal) => entry.bot.api.getWebhookInfo(signal));
  if (isOurWebhook(info, url)) {
    logger.info(context, 'Webhook already set');
    return;
  }
  await withDeadline((signal) =>
    entry.bot.api.setWebhook(
      url,
      {
        secret_token: entry.webhookSecret,
        allowed_updates: ALLOWED_UPDATES,
        max_connections: WEBHOOK_MAX_CONNECTIONS,
      },
      signal
    )
  );
  logger.info({ ...context, replaced: info.url !== '' }, 'Webhook set');
}

/** Снимает webhook бота проекта — при удалении проекта */
export async function removeWebhook(projectId: number): Promise<void> {
  const entry = requireProjectBot(projectId);
  await entry.bot.api.deleteWebhook();
  logger.info({ projectId, connectionId: entry.connectionId }, 'Webhook removed');
}

async function ensureWebhookAtStart(entry: ProjectBot): Promise<void> {
  try {
    await ensureWebhook(entry.projectId);
  } catch (error) {
    const context = { projectId: entry.projectId, connectionId: entry.connectionId };
    logger.error({ ...context, ...telegramErrorFields(error) }, 'Could not set webhook');
    captureError(error, { action: 'ensureWebhook', ...context });
  }
}

function startPolling(entry: ProjectBot): void {
  const context = { projectId: entry.projectId, connectionId: entry.connectionId };
  entry.bot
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

/**
 * Ошибка обработки обновления — в тот же разбор, что и при опросе: обработчик
 * bot.catch. Если и он отказал, ошибка уходит в журнал и Sentry отсюда. В
 * журнал идёт исходная ошибка, не BotError: в той лежит контекст с токеном бота.
 */
function isBotError(error: unknown): error is BotError<BotContext> {
  return error instanceof BotError;
}

async function reportUpdateError(entry: RegisteredBot, update: Update, error: unknown) {
  let failure = error;
  if (isBotError(failure)) {
    try {
      await entry.bot.errorHandler(failure);
      return;
    } catch (handlerFailure) {
      failure = handlerFailure;
    }
  }
  const cause = isBotError(failure) ? failure.error : failure;
  const context = {
    projectId: entry.projectId,
    connectionId: entry.connectionId,
    updateId: update.update_id,
  };
  logger.error({ ...context, ...telegramErrorFields(cause) }, 'Could not handle webhook update');
  captureError(cause, { action: 'handleWebhookUpdate', ...context });
}

async function handleQueuedUpdate(entry: RegisteredBot, update: Update): Promise<void> {
  const startedAt = Date.now();
  try {
    await entry.bot.handleUpdate(update);
    logger.info(
      {
        projectId: entry.projectId,
        connectionId: entry.connectionId,
        updateId: update.update_id,
        duration_ms: Date.now() - startedAt,
      },
      'Webhook update handled'
    );
  } catch (error) {
    await reportUpdateError(entry, update, error);
  }
}

/**
 * Последний рубеж очереди: отказал сам разбор ошибки (например, журнал). В
 * журнал писать уже нельзя — только в Sentry; captureError сам не бросает.
 */
function reportQueueFailure(entry: RegisteredBot, update: Update, error: unknown): void {
  captureError(error, {
    action: 'webhookQueue',
    projectId: entry.projectId,
    connectionId: entry.connectionId,
    updateId: update.update_id,
  });
}

/**
 * Ставит обновление из webhook в очередь бота его связки. Отказ обработки до
 * вызывающего не доходит: он разбирается в очереди, а очередь идёт дальше при
 * любой ошибке — звено цепочки не может отказать.
 */
export function enqueueUpdate(connectionId: string, update: Update): EnqueueOutcome {
  const entry = env.BOT_UPDATES_MODE === 'webhook' ? botsByConnection.get(connectionId) : undefined;
  if (!entry) {
    return 'stopped';
  }
  const queue = entry.queue;
  if (queue.pending >= QUEUE_LIMIT) {
    logger.warn(
      { projectId: entry.projectId, connectionId, pending: queue.pending },
      'Webhook queue is full, update refused'
    );
    return 'full';
  }
  queue.pending += 1;
  queue.tail = queue.tail
    .then(() => handleQueuedUpdate(entry, update))
    .catch((error: unknown) => {
      reportQueueFailure(entry, update, error);
    })
    .finally(() => {
      queue.pending -= 1;
    });
  return 'queued';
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
    started.forEach(startPolling);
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

/** true — очереди опустели до срока */
async function drainQueues(entries: RegisteredBot[]): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, DRAIN_TIMEOUT_MS);
  });
  const drained = Promise.all(entries.map((entry) => entry.queue.tail)).then(() => true);
  try {
    return await Promise.race([drained, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Звать после остановки HTTP: новых обновлений уже нет. Принятые
 * дорабатываются в пределах срока; опрос останавливается; webhook остаётся —
 * Telegram подержит обновления до запуска.
 */
export async function stopBots(): Promise<void> {
  const entries = [...botsByProject.values()];
  if (!(await drainQueues(entries))) {
    const dropped = entries.reduce((sum, entry) => sum + entry.queue.pending, 0);
    logger.warn({ dropped }, 'Stopped before all webhook updates were handled');
  }
  await Promise.all(
    entries.filter((entry) => entry.bot.isRunning()).map((entry) => entry.bot.stop())
  );
  botsByProject.clear();
  botsByConnection.clear();
  logger.info({ stopped: entries.length }, 'Bots stopped');
}
