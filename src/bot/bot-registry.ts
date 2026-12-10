import { API_CONSTANTS, Bot, GrammyError, type Api } from 'grammy';
import type { TelegramConnection } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { captureError } from '../config/sentry.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { logger } from '../utils/logger.js';
import { registerHandlers } from './bot.js';

/** Входной путь webhook; в конце — номер связки (uuid), его не перебрать */
export const WEBHOOK_PATH = '/telegram/webhook/';

/** Те же типы обновлений, что Telegram присылает по умолчанию и при опросе */
const ALLOWED_UPDATES = API_CONSTANTS.DEFAULT_UPDATE_TYPES;

/** Ответ getMe, по которому токен отозван: 401 — отозван, 404 — такого токена нет */
const REVOKED_TOKEN_CODES = new Set([401, 404]);

/** Сколько ждать getMe при запуске: дольше — Telegram недоступен, бот пропускается */
const GET_ME_TIMEOUT_MS = 15_000;

/** Бот проекта, запущенный в этом процессе */
export interface ProjectBot {
  projectId: number;
  connectionId: string;
  webhookSecret: string;
  bot: Bot;
}

interface ConnectionContext {
  projectId: number;
  connectionId: string;
}

const botsByProject = new Map<number, ProjectBot>();
const botsByConnection = new Map<string, ProjectBot>();

/** Бот проекта; null — проекта нет в реестре (нет связки, токен отозван, бот не запустился) */
export function getProjectBot(projectId: number): Bot | null {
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

function requireProjectBot(projectId: number): ProjectBot {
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
    return;
  }
  logger.error({ ...context, error }, 'Could not reach Telegram, bot not started');
  captureError(error, { action: 'startProjectBot', ...context });
}

/**
 * Сигнал отмены getMe по сроку. Типы grammy описывают сигнал старой библиотекой
 * abort-controller; встроенный сигнал Node подходит ему по делу, но не по типу.
 */
function getMeDeadline(): Parameters<Api['getMe']>[0] {
  return AbortSignal.timeout(GET_ME_TIMEOUT_MS) as unknown as Parameters<Api['getMe']>[0];
}

async function launchBot(connection: TelegramConnection): Promise<ProjectBot | null> {
  const context = connectionContext(connection);
  const token = await readToken(context);
  if (token === null) {
    return null;
  }

  const instance = new Bot(token);
  const startedAt = Date.now();
  try {
    // Не instance.init(): он повторяет сетевые ошибки без предела, и запуск
    // повис бы на одном недоступном боте
    instance.botInfo = await instance.api.getMe(getMeDeadline());
  } catch (error) {
    await handleInitFailure(error, context);
    return null;
  }
  registerHandlers(instance);

  const entry: ProjectBot = { ...context, webhookSecret: connection.webhookSecret, bot: instance };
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
 * отдаёт, поэтому сверяются адрес и подписка: адрес содержит номер связки, а
 * секрет у связки задаётся один раз при создании — тот же адрес значит, что
 * webhook ставили мы и с этим секретом.
 */
export async function ensureWebhook(projectId: number): Promise<void> {
  const entry = requireProjectBot(projectId);
  const context = { projectId, connectionId: entry.connectionId };
  const url = webhookUrl(entry.connectionId);
  const info = await entry.bot.api.getWebhookInfo();
  if (info.url === url && hasAllowedUpdates(info.allowed_updates)) {
    logger.info(context, 'Webhook already set');
    return;
  }
  await entry.bot.api.setWebhook(url, {
    secret_token: entry.webhookSecret,
    allowed_updates: ALLOWED_UPDATES,
  });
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
    logger.error({ ...context, error }, 'Could not set webhook');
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
      logger.error({ ...context, error }, 'Polling stopped with an error');
      captureError(error, { action: 'botPolling', ...context });
    });
}

/**
 * Запускает ботов всех рабочих связок. Бот, который не поднялся, пропускается —
 * процесс живёт ради остальных проектов. Опрос — режим локальной разработки,
 * поэтому только для одного бота: больше связок значит, что опросом запустили
 * базу с чужими ботами, а опрос снимает их webhook.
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
  } else {
    await Promise.all(started.map(ensureWebhookAtStart));
  }
  logger.info({ mode, connections: connections.length, started: started.length }, 'Bots started');
}

/** Опрос останавливается; webhook остаётся — Telegram подержит обновления до запуска */
export async function stopBots(): Promise<void> {
  const entries = [...botsByProject.values()];
  await Promise.all(
    entries.filter((entry) => entry.bot.isRunning()).map((entry) => entry.bot.stop())
  );
  botsByProject.clear();
  botsByConnection.clear();
  logger.info({ stopped: entries.length }, 'Bots stopped');
}
