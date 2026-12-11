import { randomInt } from 'node:crypto';
import type { Api } from 'grammy';
import type { Project, TelegramConnection } from '../generated/prisma/client.js';
import { captureError } from '../config/sentry.js';
import { getRedisClient } from '../config/redis-client.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { getProjectBot, setProjectGroup } from '../bot/bot-registry.js';
import { logger } from '../utils/logger.js';
import { markStepDone, readWizardMarks } from './wizard.service.js';
import { checkProjectConnection, setConnectionStatus } from './connection-watch.service.js';
import { cancelAllSlaTimers } from './sla.service.js';
import { cancelAutocloseTimer } from './autoclose.service.js';

/**
 * Шаг «Группа» мастера: код на 15 минут, проверки группы, состояние для
 * страницы, «Проверить снова». Разбор команды /connect и ответ в группу —
 * в bot/handlers/connect.ts.
 *
 */

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_TTL_MS = 15 * 60_000;
const OUTCOME_TTL_SECONDS = 15 * 60;

export type GroupRefusal =
  | 'BASIC_GROUP'
  | 'TOPICS_DISABLED'
  | 'BOT_NOT_ADMIN'
  | 'TOPICS_RIGHT_MISSING'
  | 'OTHER_PERSON'
  | 'GROUP_TAKEN'
  /** Группа стала супергруппой (или чата больше нет): прежний номер не годится */
  | 'GROUP_MIGRATED';

interface FailedOutcome {
  code: GroupRefusal;
  chatId: number;
  fromId: number;
  at: string;
}

export interface GroupState {
  status: 'waiting' | 'failed' | 'connected';
  code: string | null;
  expiresAt: string | null;
  error: GroupRefusal | null;
  groupTitle: string | null;
}

export interface GroupCheck {
  project: Project;
  chatId: number;
  chatType: 'group' | 'supergroup';
  fromId: number;
  botId: number;
  api: Api;
}

function outcomeKey(projectId: number): string {
  return `wizard:group:outcome:${String(projectId)}`;
}

async function saveFailure(projectId: number, code: GroupRefusal, chatId: number, fromId: number) {
  const outcome: FailedOutcome = { code, chatId, fromId, at: new Date().toISOString() };
  await getRedisClient().set(outcomeKey(projectId), JSON.stringify(outcome), 'EX', OUTCOME_TTL_SECONDS);
  logger.info({ projectId, code }, 'Group link refused');
  return code;
}

async function readFailure(projectId: number): Promise<FailedOutcome | null> {
  const raw = await getRedisClient().get(outcomeKey(projectId));
  return raw === null ? null : (JSON.parse(raw) as FailedOutcome);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

/** Запись о привязке уже в базе: сбой дальше не отменяет её, а попадает в журнал. */
async function finishLink(project: Project, chatId: number): Promise<void> {
  try {
    await telegramConnectionRepository.clearLinkCode(project.id);
    await projectRepository.updateWizardSteps(
      project.id,
      markStepDone(readWizardMarks(project.wizardSteps), 'group')
    );
    await getRedisClient().del(outcomeKey(project.id));
  } catch (error) {
    logger.error({ error, projectId: project.id, chatId }, 'Group linked, but follow-up steps failed');
    captureError(error, { action: 'finishGroupLink', projectId: project.id, chatId });
  }
}

async function clearVisitorTopics(previous: TelegramConnection): Promise<void> {
  const { projectId } = previous;
  let topics: Awaited<ReturnType<typeof userRepository.clearTopics>>;
  try {
    topics = await userRepository.clearTopics(projectId);
  } catch (error) {
    logger.error({ error, projectId }, 'Не удалось сбросить темы, возвращаем прежнюю группу');
    captureError(error, { action: 'clearRelinkTopics', projectId });
    await telegramConnectionRepository.update(projectId, {
      groupId: previous.groupId,
      groupTitle: previous.groupTitle,
      groupLinkedByTgUserId: previous.groupLinkedByTgUserId,
    });
    setProjectGroup(projectId, Number(previous.groupId));
    throw error;
  }
  for (const { id, topicId } of topics) {
    if (topicId === null) continue;
    await Promise.all([cancelAllSlaTimers(id, topicId), cancelAutocloseTimer(id, topicId)]);
  }
  logger.info({ projectId, count: topics.length }, 'Темы посетителей сброшены, отмена старых таймеров запрошена');
}

/** Проверки группы в порядке макета; null — группа подключена. */
export async function checkGroupLink(check: GroupCheck): Promise<GroupRefusal | null> {
  const { project, chatId, chatType, fromId, botId, api } = check;
  const fail = (code: GroupRefusal) => saveFailure(project.id, code, chatId, fromId);
  if (chatType === 'group') return fail('BASIC_GROUP');
  const inspection = await checkProjectConnection(project.id, { api, chatId, botId });
  if (inspection.status === 'GROUP_LOST') return fail(inspection.refusal);
  if (inspection.status === 'TOKEN_REVOKED') throw new Error('Токен бота отозван');
  const { chat } = inspection;
  const owner = await accountRepository.findById(project.accountId);
  if (owner?.tgUserId === null || owner?.tgUserId === undefined || owner.tgUserId !== BigInt(fromId)) {
    return fail('OTHER_PERSON');
  }
  const occupied = await telegramConnectionRepository.findByGroupId(BigInt(chatId));
  if (occupied && occupied.projectId !== project.id) return fail('GROUP_TAKEN');
  const previous = await telegramConnectionRepository.findByProjectId(project.id);
  try {
    await telegramConnectionRepository.update(project.id, {
      groupId: BigInt(chatId),
      groupTitle: chat.title,
      groupLinkedByTgUserId: BigInt(fromId),
    });
  } catch (error) {
    if (isUniqueViolation(error)) return fail('GROUP_TAKEN');
    throw error;
  }
  // Сразу после записи, до любых других await: реестр меняется синхронно
  try {
    setProjectGroup(project.id, chatId);
  } catch (error) {
    logger.error({ error, projectId: project.id, chatId }, 'Group saved, but the running bot was not updated');
    captureError(error, { action: 'setProjectGroup', projectId: project.id, chatId });
  }
  if (previous && previous.groupId !== null && previous.groupId !== BigInt(chatId)) {
    await clearVisitorTopics(previous);
  }
  if (previous?.status === 'GROUP_LOST') {
    await setConnectionStatus(project.id, 'ACTIVE', 'group_relinked');
  }
  await finishLink(project, chatId);
  logger.info({ projectId: project.id, chatId }, 'Group linked');
  return null;
}

/** Каждый запрос нового кода заменяет предыдущий; 'ALREADY_LINKED' — группа уже привязана. */
export async function issueGroupCode(
  projectId: number,
  options?: { relink?: boolean }
): Promise<{ code: string; expiresAt: Date } | 'ALREADY_LINKED'> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection) throw new Error(`Project ${String(projectId)} has no Telegram connection`);
  if (connection.groupId !== null && !options?.relink) return 'ALREADY_LINKED';
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    try {
      await telegramConnectionRepository.setLinkCode(projectId, code, expiresAt);
      await getRedisClient().del(outcomeKey(projectId));
      logger.info({ projectId, relink: options?.relink ?? false }, 'Код привязки группы выдан');
      return { code, expiresAt };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error('Could not allocate group link code');
}

export async function getGroupState(projectId: number): Promise<GroupState> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection) throw new Error(`Project ${String(projectId)} has no Telegram connection`);
  if (connection.groupId !== null) {
    return { status: 'connected', code: null, expiresAt: null, error: null, groupTitle: connection.groupTitle };
  }
  const failure = await readFailure(projectId);
  return {
    status: failure ? 'failed' : 'waiting',
    code: connection.linkCode,
    expiresAt: connection.linkCodeExpiresAt?.toISOString() ?? null,
    error: failure?.code ?? null,
    groupTitle: null,
  };
}

export async function getRelinkState(projectId: number): Promise<{
  code: string; expiresAt: string | null; error: GroupRefusal | null;
} | null> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection?.linkCode) return null;
  const failure = await readFailure(projectId);
  return {
    code: connection.linkCode,
    expiresAt: connection.linkCodeExpiresAt?.toISOString() ?? null,
    error: failure?.code ?? null,
  };
}

export async function cancelGroupRelink(projectId: number): Promise<void> {
  await telegramConnectionRepository.clearLinkCode(projectId);
  await getRedisClient().del(outcomeKey(projectId));
  logger.info({ projectId }, 'Код смены группы отменён');
}

/** Повтор проверок после смены настроек группы; команда снова не нужна. */
export async function retryGroupCheck(project: Project): Promise<GroupRefusal | null> {
  const failure = await readFailure(project.id);
  if (!failure) return null;
  const bot = getProjectBot(project.id);
  if (!bot?.botInfo) throw new Error(`Bot of project ${String(project.id)} is not running`);
  // Тип чата уточняет сама проверка (getChat по сохранённому номеру)
  return checkGroupLink({
    project,
    chatId: failure.chatId,
    chatType: 'supergroup',
    fromId: failure.fromId,
    botId: bot.botInfo.id,
    api: bot.api,
  });
}

/** Исход команды /connect КОД в группе */
export type ConnectCommandOutcome = 'INVALID_CODE' | 'EXPIRED' | 'REFUSED' | 'LINKED' | 'IGNORED';

export interface ConnectCommand {
  code: string;
  /** Проект бота, получившего команду */
  projectId: number;
  chatId: number;
  chatType: string;
  fromId: number;
  botId: number;
  api: Api;
}

/** Код должен быть выдан именно проекту этого бота и не устареть. */
export async function connectGroupByCode(command: ConnectCommand): Promise<ConnectCommandOutcome> {
  const connection = await telegramConnectionRepository.findByLinkCode(command.code);
  if (!connection || connection.projectId !== command.projectId) return 'INVALID_CODE';
  if (!connection.linkCodeExpiresAt || connection.linkCodeExpiresAt.getTime() <= Date.now()) {
    return 'EXPIRED';
  }
  const project = await projectRepository.findById(connection.projectId);
  if (!project || (command.chatType !== 'group' && command.chatType !== 'supergroup')) {
    return 'IGNORED';
  }
  const refusal = await checkGroupLink({
    project,
    chatId: command.chatId,
    chatType: command.chatType,
    fromId: command.fromId,
    botId: command.botId,
    api: command.api,
  });
  return refusal === null ? 'LINKED' : 'REFUSED';
}
