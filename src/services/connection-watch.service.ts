import type { Api } from 'grammy';
import type { ChatFullInfo } from 'grammy/types';
import { Redis } from 'ioredis';
import type { TelegramConnectionStatus } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { getRedisConnection } from '../config/redis.js';
import { captureError } from '../config/sentry.js';
import { withDeadline } from '../bot/telegram-calls.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { logger } from '../utils/logger.js';
import { recordProjectEvent, type ProjectEventInput } from './project-event.service.js';
import { CONNECTION_CHECK_INTERVAL_MS, scheduleConnectionResend } from '../jobs/queues.js';

export const STATUS_EVENTS = {
  ACTIVE: { kind: 'GROUP', code: 'GROUP_ACCESS_RESTORED', severity: 'INFO' },
  GROUP_LOST: { kind: 'GROUP', code: 'GROUP_ACCESS_LOST', severity: 'ERROR' },
  TOKEN_REVOKED: { kind: 'BOT', code: 'TOKEN_REVOKED', severity: 'ERROR' },
} as const satisfies Record<TelegramConnectionStatus, ProjectEventInput>;

const OWNER_MESSAGES = {
  ACTIVE: 'Бот снова видит группу поддержки.',
  GROUP_LOST:
    'Бот потерял доступ к группе поддержки. Верните боту права администратора и управление темами или подключите другую группу.',
  TOKEN_REVOKED: 'Токен бота отозван. Подключите бота снова с новым токеном.',
} as const;

const RESEND_FROM_TTL_SECONDS = 24 * 60 * 60;

async function withResendBoundary<T>(
  projectId: number,
  action: string,
  operation: (redis: Redis, key: string) => Promise<T>
): Promise<T | undefined> {
  const started = Date.now();
  const key = `connection:resend-from:${String(projectId)}`;
  const context = { projectId, key, action, trace_id: `connection-resend:${String(projectId)}` };
  let redis: Redis | undefined;
  try {
    redis = new Redis({
      ...getRedisConnection(),
      lazyConnect: true,
      connectTimeout: 1000,
      retryStrategy: () => null,
    });
    redis.on('error', () => {
      logger.warn(context, 'Ошибка подключения к Redis для границы повтора');
    });
    return await operation(redis, key);
  } catch (error) {
    logger.warn(
      { ...context, duration_ms: Date.now() - started },
      'Не удалось обработать границу повтора'
    );
    captureError(error, context);
    return undefined;
  } finally {
    redis?.disconnect();
  }
}

async function saveResendBoundary(projectId: number, brokenAt: Date): Promise<Date> {
  const saved = await withResendBoundary(
    projectId,
    'save_connection_resend_from',
    async (redis, key) => {
      const value = await redis.get(key);
      const previous = value ? new Date(value) : null;
      const earliest = previous && previous < brokenAt ? previous : brokenAt;
      await redis.set(key, earliest.toISOString(), 'EX', RESEND_FROM_TTL_SECONDS);
      return earliest;
    }
  );
  return saved ?? brokenAt;
}

async function findBreakTimeForRestore(
  projectId: number,
  status: TelegramConnectionStatus
): Promise<Date | null> {
  if (status !== 'ACTIVE') return null;
  const previous = await telegramConnectionRepository.findByProjectId(projectId);
  return previous?.status === 'GROUP_LOST' ? previous.statusChangedAt : null;
}

/** Из ошибки Telegram берём только код: запрос и описание могут содержать токен. */
function connectionErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('error_code' in error)) return undefined;
  return typeof error.error_code === 'number' ? error.error_code : undefined;
}

export function isGroupMigration(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('parameters' in error)) return false;
  const parameters = error.parameters;
  return (
    typeof parameters === 'object' && parameters !== null && 'migrate_to_chat_id' in parameters
  );
}

async function ownerNotification(projectId: number, status: TelegramConnectionStatus) {
  const context = { projectId, status, trace_id: `connection:${String(projectId)}` };
  const project = await projectRepository.findById(projectId);
  const account = project ? await accountRepository.findById(project.accountId) : null;
  const { getServiceBot } = await import('../bot/service-bot.js');
  const bot = getServiceBot();
  if (account?.tgUserId == null || !bot || !env.SUPPORT_DOMAIN) {
    logger.warn(
      context,
      'Не удалось уведомить владельца: нет номера, служебного бота или адреса кабинета'
    );
    return null;
  }
  const text = `Проект «${project?.name ?? String(projectId)}». ${OWNER_MESSAGES[status]}\nКабинет: https://${env.SUPPORT_DOMAIN}/admin/`;
  return { bot, chatId: String(account.tgUserId), text };
}

async function notifyOwner(projectId: number, status: TelegramConnectionStatus): Promise<void> {
  const started = Date.now();
  const context = { projectId, status, trace_id: `connection:${String(projectId)}` };
  try {
    const notification = await ownerNotification(projectId, status);
    if (!notification) return;
    const { bot, chatId, text } = notification;
    const options = { link_preview_options: { is_disabled: true } };
    await withDeadline((signal) => bot.api.sendMessage(chatId, text, options, signal));
    logger.info(
      { ...context, duration_ms: Date.now() - started },
      'Владелец уведомлён о состоянии связи'
    );
  } catch (error) {
    logger.warn(
      { ...context, code: connectionErrorCode(error), duration_ms: Date.now() - started },
      'Не удалось доставить уведомление владельцу'
    );
  }
}

/** Условная запись в БД защищает от одинаковых событий, в том числе из разных процессов. */
export async function setConnectionStatus(
  projectId: number,
  status: TelegramConnectionStatus,
  reason: string,
  options: { eventRecorded?: boolean } = {}
): Promise<void> {
  const started = Date.now();
  const context = { projectId, status, reason, trace_id: `connection:${String(projectId)}` };
  try {
    const brokenAt = await findBreakTimeForRestore(projectId, status);
    if (!(await telegramConnectionRepository.changeStatus(projectId, status))) return;
    logger.info(
      { ...context, duration_ms: Date.now() - started },
      'Состояние связи проекта изменено'
    );
    if (!options.eventRecorded) await recordProjectEvent(projectId, STATUS_EVENTS[status]);
    // Не ждём: отправка владельцу не должна задерживать доставку (notifyOwner сама ловит ошибки)
    void notifyOwner(projectId, status);
    if (brokenAt)
      await scheduleConnectionResend(projectId, await saveResendBoundary(projectId, brokenAt));
  } catch (error) {
    logger.error(
      { ...context, duration_ms: Date.now() - started },
      'Не удалось сохранить состояние связи проекта'
    );
    captureError(error, { ...context, action: 'setConnectionStatus' });
  }
}

/** ResendResult хранит описание Telegram без кода 429; resendMessage не меняем. */
function resendRetryDelay(deliveryError: string | null): number | null {
  if (!deliveryError || !/Too Many Requests|\b429\b/i.test(deliveryError)) return null;
  const seconds = Number(/retry after (\d+)/i.exec(deliveryError)?.[1] ?? 0);
  return Math.max(CONNECTION_CHECK_INTERVAL_MS, seconds * 1000);
}

async function resendCandidates(
  projectId: number,
  brokenAt: Date,
  ids: { id: string }[]
): Promise<boolean> {
  const { resendMessage } = await import('./resend.service.js');
  for (const { id } of ids) {
    if (!(await canResend(projectId, brokenAt))) return false;
    const result = await resendMessage(projectId, id);
    const delay = result.status === 'failed' ? resendRetryDelay(result.record.deliveryError) : null;
    if (delay !== null) {
      logger.warn(
        { projectId, delay, trace_id: `connection-resend:${String(projectId)}` },
        'Повтор отложен: Telegram ограничил отправку'
      );
      await scheduleConnectionResend(projectId, brokenAt, delay);
      return false;
    }
  }
  return true;
}

async function canResend(projectId: number, brokenAt: Date): Promise<boolean> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (connection?.status !== 'ACTIVE') return false;
  const { getSupportDesk } = await import('../bot/bot-registry.js');
  if (getSupportDesk(projectId)) return true;
  logger.warn(
    { projectId, trace_id: `connection-resend:${String(projectId)}` },
    'Повтор отложен: бот проекта не запущен или группа не задана'
  );
  await scheduleConnectionResend(projectId, brokenAt, CONNECTION_CHECK_INTERVAL_MS);
  return false;
}

/** Общий повтор для восстановления через событие Telegram и фоновую проверку. */
export async function resendAfterRestore(
  projectId: number,
  brokenAt: Date,
  now = new Date()
): Promise<void> {
  const started = Date.now();
  const context = { projectId, trace_id: `connection-resend:${String(projectId)}` };
  logger.info(context, 'Начат повтор сообщений после восстановления связи');
  try {
    const candidates = await messageRepository.findResendCandidates(projectId, brokenAt, now);
    if (await resendCandidates(projectId, brokenAt, candidates)) {
      await withResendBoundary(projectId, 'clear_connection_resend_from', (redis, key) =>
        redis.del(key)
      );
    }
    logger.info({ ...context, duration_ms: Date.now() - started }, 'Повтор сообщений завершён');
  } catch (error) {
    logger.error(
      { ...context, duration_ms: Date.now() - started },
      'Не удалось повторить сообщения'
    );
    captureError(error, { ...context, action: 'resend_after_restore' });
    throw error;
  }
}

interface ConnectionProbe {
  api: Api;
  chatId: number;
  botId: number;
}

type GroupInspection =
  | { status: 'ACTIVE'; chat: ChatFullInfo.SupergroupChat }
  | { status: 'TOKEN_REVOKED' }
  | {
      status: 'GROUP_LOST';
      refusal:
        | 'BASIC_GROUP'
        | 'TOPICS_DISABLED'
        | 'BOT_NOT_ADMIN'
        | 'TOPICS_RIGHT_MISSING'
        | 'GROUP_MIGRATED';
      migrated?: boolean;
    };

async function inspectGroup({ api, chatId, botId }: ConnectionProbe): Promise<GroupInspection> {
  const chat = await withDeadline((signal) => api.getChat(chatId, signal));
  if (chat.type === 'group') return { status: 'GROUP_LOST', refusal: 'BASIC_GROUP' };
  if (chat.type !== 'supergroup' || !chat.is_forum)
    return { status: 'GROUP_LOST', refusal: 'TOPICS_DISABLED' };
  const member = await withDeadline((signal) => api.getChatMember(chatId, botId, signal));
  if (member.status !== 'administrator' && member.status !== 'creator') {
    return { status: 'GROUP_LOST', refusal: 'BOT_NOT_ADMIN' };
  }
  if (member.status === 'administrator' && !member.can_manage_topics) {
    return { status: 'GROUP_LOST', refusal: 'TOPICS_RIGHT_MISSING' };
  }
  return { status: 'ACTIVE', chat };
}

export function isChatMissing(error: unknown): boolean {
  return (
    connectionErrorCode(error) === 400 &&
    typeof error === 'object' &&
    error !== null &&
    'description' in error &&
    typeof error.description === 'string' &&
    /chat not found/i.test(error.description)
  );
}

/** wizard — проверка мастера: отказ 403 пробрасывается, как до слежения за связью. */
async function probeGroup(
  projectId: number,
  probe: ConnectionProbe,
  wizard: boolean
): Promise<GroupInspection> {
  const started = Date.now();
  const context = { projectId, trace_id: `connection:${String(projectId)}` };
  try {
    const result = await inspectGroup(probe);
    logger.info(
      { ...context, status: result.status, duration_ms: Date.now() - started },
      'Связь с группой проверена'
    );
    return result;
  } catch (error) {
    const code = connectionErrorCode(error);
    logger.warn(
      { ...context, code, duration_ms: Date.now() - started },
      'Проверка связи с Telegram завершилась отказом'
    );
    if (isGroupMigration(error))
      return { status: 'GROUP_LOST', refusal: 'GROUP_MIGRATED', migrated: true };
    if (code === 401 || code === 404) return { status: 'TOKEN_REVOKED' };
    if (isChatMissing(error) || (code === 403 && !wizard))
      return { status: 'GROUP_LOST', refusal: 'GROUP_MIGRATED' };
    throw error;
  }
}

export function checkProjectConnection(projectId: number): Promise<TelegramConnectionStatus>;
/** Для мастера до привязки: та же проверка с подробной причиной отказа и проверяемой группой. */
export function checkProjectConnection(
  projectId: number,
  probe: ConnectionProbe
): Promise<GroupInspection>;
/** Только чтение: сетевые ошибки пробрасываются, чтобы не менять состояние по временному сбою. */
export async function checkProjectConnection(
  projectId: number,
  probe?: ConnectionProbe
): Promise<TelegramConnectionStatus | GroupInspection> {
  if (probe) return probeGroup(projectId, probe, true);
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection) throw new Error('У проекта нет подключения Telegram');
  if (connection.status === 'TOKEN_REVOKED') return 'TOKEN_REVOKED';
  if (connection.groupId === null) return 'GROUP_LOST';
  const { getProjectBot } = await import('../bot/bot-registry.js');
  const bot = getProjectBot(projectId);
  if (!bot) throw new Error('Бот проекта не запущен');
  const result = await probeGroup(
    projectId,
    { api: bot.api, chatId: Number(connection.groupId), botId: Number(connection.botId) },
    false
  );
  // Миграцию нельзя принимать за потерю доступа: нужен новый номер группы.
  if (result.status === 'GROUP_LOST' && result.migrated) {
    throw new Error('Группа преобразована в супергруппу: требуется проверить привязку');
  }
  return result.status;
}
