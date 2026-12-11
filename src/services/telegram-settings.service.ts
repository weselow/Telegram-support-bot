import type {
  Project,
  TelegramConnection,
  TelegramConnectionStatus,
} from '../generated/prisma/client.js';
import { connectProjectBot, getProjectBot } from '../bot/bot-registry.js';
import { captureError } from '../config/sentry.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { scheduleConnectionResend } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';
import { forgetProjectBotInfo } from './bot-info.service.js';
import { checkProjectConnection, setConnectionStatus } from './connection-watch.service.js';
import { recordProjectEvent } from './project-event.service.js';
import { askTelegram } from './wizard-bot.service.js';

export type TokenRefusal =
  | 'TOKEN_REJECTED'
  | 'TELEGRAM_UNAVAILABLE'
  | 'BOT_NOT_CONNECTED'
  | 'OTHER_BOT'
  | 'WEBHOOK_FAILED';
export type BotRights = 'ok' | 'not-admin' | 'no-topics-right' | 'not-in-group';

export interface TelegramSettingsView {
  bot: {
    name: string | null;
    username: string;
    status: TelegramConnectionStatus;
    statusChangedAt: string | null;
    connectedAt: string;
  } | null;
  group: {
    title: string | null;
    linkedAt: string | null;
    linkedBy: { name: string | null; username: string | null } | null;
    rights: BotRights | null;
    checkedAt: string | null;
  } | null;
}

/** Ошибки внешних вызовов могут содержать адрес с токеном. Передаём только код. */
function telegramErrorCode(error: unknown): number | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'error_code' in error &&
    typeof error.error_code === 'number'
    ? error.error_code
    : undefined;
}

function failureContext(error: unknown, projectId: number, action: string) {
  return {
    projectId,
    action,
    code: telegramErrorCode(error),
    trace_id: `telegram-settings:${String(projectId)}`,
  };
}

export function reportTelegramSettingsFailure(
  error: unknown,
  projectId: number,
  action: string,
  level: 'warn' | 'error' = 'warn'
): void {
  const context = failureContext(error, projectId, action);
  logger[level](context, 'Не удалось выполнить действие с Telegram');
  captureError(new Error('Не удалось выполнить действие с Telegram'), context);
}

function rightsOf(result: Awaited<ReturnType<typeof checkProjectConnection>>): BotRights | null {
  if (result.status === 'ACTIVE') return 'ok';
  if (result.status === 'TOKEN_REVOKED') return null;
  switch (result.refusal) {
    case 'BOT_NOT_ADMIN':
      return 'not-admin';
    case 'TOPICS_RIGHT_MISSING':
    case 'TOPICS_DISABLED':
      return 'no-topics-right';
    default:
      return 'not-in-group';
  }
}

async function inspectRights(
  connection: TelegramConnection
): Promise<{ rights: BotRights | null; checkedAt: string | null }> {
  const bot = getProjectBot(connection.projectId);
  const unknown = { rights: null, checkedAt: null };
  if (!bot || connection.status === 'TOKEN_REVOKED' || connection.groupId === null) return unknown;
  try {
    // Проверка внутри checkProjectConnection уже ограничивает каждый вызов withDeadline.
    const result = await checkProjectConnection(connection.projectId, {
      api: bot.api,
      chatId: Number(connection.groupId),
      botId: Number(connection.botId),
    });
    const rights = rightsOf(result);
    if (rights === null) return unknown;
    return { rights, checkedAt: new Date().toISOString() };
  } catch (error) {
    if (telegramErrorCode(error) === 403) {
      logger.warn(
        failureContext(error, connection.projectId, 'inspectTelegramRights'),
        'Бот не видит группу'
      );
      return { rights: 'not-in-group', checkedAt: new Date().toISOString() };
    }
    reportTelegramSettingsFailure(error, connection.projectId, 'inspectTelegramRights');
    return unknown;
  }
}

async function reconnectBot(projectId: number): Promise<boolean> {
  forgetProjectBotInfo(projectId, 'bot token replaced');
  try {
    await connectProjectBot(projectId);
    return true;
  } catch (error) {
    reportTelegramSettingsFailure(error, projectId, 'replaceBotToken', 'error');
    return false;
  }
}

async function finishTokenReplacement(current: TelegramConnection): Promise<void> {
  if (current.status === 'TOKEN_REVOKED' && current.statusChangedAt !== null) {
    await scheduleConnectionResend(current.projectId, current.statusChangedAt);
  }
  await recordProjectEvent(current.projectId, {
    kind: 'BOT',
    code: 'BOT_TOKEN_REPLACED',
    severity: 'INFO',
  });
  logger.info(
    { projectId: current.projectId, trace_id: `telegram-settings:${String(current.projectId)}` },
    'Токен бота заменён'
  );
}

async function linkedBy(project: Project, connection: TelegramConnection) {
  if (connection.groupLinkedByTgUserId === null) return null;
  const account = await accountRepository.findById(project.accountId);
  return account?.tgUserId === connection.groupLinkedByTgUserId
    ? { name: account.name, username: account.tgUsername }
    : { name: `сотрудник (${String(connection.groupLinkedByTgUserId)})`, username: null };
}

/** Имя прежнего бота для отказа OTHER_BOT, без обращения к Telegram и реестру. */
export async function getTelegramBotUsername(project: Project): Promise<string | null> {
  return (await telegramConnectionRepository.findByProjectId(project.id))?.botUsername ?? null;
}

/** Только выбранные поля: шифр токена и секрет webhook никогда не попадают в ответ. */
export async function getTelegramSettings(project: Project): Promise<TelegramSettingsView> {
  const connection = await telegramConnectionRepository.findByProjectId(project.id);
  if (!connection) return { bot: null, group: null };
  const bot = {
    name: connection.botName,
    username: connection.botUsername,
    status: connection.status,
    statusChangedAt: connection.statusChangedAt?.toISOString() ?? null,
    connectedAt: connection.createdAt.toISOString(),
  };
  if (connection.groupId === null) return { bot, group: null };
  const group = {
    title: connection.groupTitle,
    linkedAt: connection.groupLinkedAt?.toISOString() ?? null,
    linkedBy: await linkedBy(project, connection),
    ...(await inspectRights(connection)),
  };
  return { bot, group };
}

/** Сетевой сбой не меняет сохранённое состояние связи. */
export async function checkTelegramSettings(project: Project): Promise<TelegramSettingsView> {
  try {
    const status = await checkProjectConnection(project.id);
    await setConnectionStatus(project.id, status, 'settings_check');
  } catch (error) {
    if (error instanceof Error && error.message === 'Бот проекта не запущен') {
      logger.warn(
        failureContext(error, project.id, 'checkTelegramSettings'),
        'Бот проекта не запущен'
      );
    } else {
      reportTelegramSettingsFailure(error, project.id, 'checkTelegramSettings');
    }
    const view = await getTelegramSettings(project);
    if (view.group) {
      view.group.rights = null;
      view.group.checkedAt = null;
    }
    return view;
  }
  return getTelegramSettings(project);
}

/** Меняем только токен прежнего бота; группа, темы и отметки мастера сохраняются. */
export async function replaceBotToken(
  project: Project,
  token: string
): Promise<TokenRefusal | null> {
  const context = { projectId: project.id, accountId: project.accountId };
  const me = await askTelegram(token, context);
  if (typeof me === 'string') return me;
  const current = await telegramConnectionRepository.findByProjectId(project.id);
  if (!current) return 'BOT_NOT_CONNECTED';
  if (BigInt(me.id) !== current.botId) return 'OTHER_BOT';
  await telegramConnectionRepository.update(project.id, {
    botToken: token,
    botUsername: me.username,
    botName: me.first_name,
  });
  if (!(await reconnectBot(project.id))) return 'WEBHOOK_FAILED';
  if (current.status === 'TOKEN_REVOKED') {
    await telegramConnectionRepository.update(project.id, { status: 'ACTIVE' });
  }
  await finishTokenReplacement(current);
  return null;
}
