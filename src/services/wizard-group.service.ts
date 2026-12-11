import { randomInt } from 'node:crypto';
import { GrammyError, type Api } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import type { Project } from '../generated/prisma/client.js';
import { captureError } from '../config/sentry.js';
import { getRedisClient } from '../config/redis-client.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { logger } from '../utils/logger.js';
import { markStepDone, readWizardMarks } from './wizard.service.js';

/**
 * Шаг «Группа» мастера: код на 15 минут, проверки группы, состояние для
 * страницы, «Проверить снова». Разбор команды /connect и ответ в группу —
 * в bot/handlers/connect.ts.
 *
 * Сервис не импортирует реестр ботов (реестр подключает обработчики, а те —
 * этот сервис): нужное от реестра ему передаёт сам реестр через useGroupRuntime.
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

/** Что сервису нужно от реестра запущенных ботов */
export interface GroupRuntime {
  setProjectGroup(projectId: number, groupId: number): void;
  getProjectBot(projectId: number): { api: Api; botInfo?: UserFromGetMe } | null;
}

let runtime: GroupRuntime | null = null;

/** Вызывает реестр ботов при загрузке */
export function useGroupRuntime(next: GroupRuntime | null): void {
  runtime = next;
}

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

/** Telegram сообщает, что группа перенесена (стала супергруппой) или чата нет */
function isGroupGone(error: unknown): boolean {
  if (!(error instanceof GrammyError)) return false;
  return (
    error.parameters.migrate_to_chat_id !== undefined ||
    (error.error_code === 400 && /chat not found/i.test(error.description))
  );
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

/** Проверки группы в порядке макета; null — группа подключена. */
export async function checkGroupLink(check: GroupCheck): Promise<GroupRefusal | null> {
  const { project, chatId, chatType, fromId, botId, api } = check;
  const fail = (code: GroupRefusal) => saveFailure(project.id, code, chatId, fromId);
  if (chatType === 'group') return fail('BASIC_GROUP');
  let chat;
  let member;
  try {
    chat = await api.getChat(chatId);
    if (chat.type === 'group') return await fail('BASIC_GROUP');
    if (chat.type !== 'supergroup' || !chat.is_forum) return await fail('TOPICS_DISABLED');
    member = await api.getChatMember(chatId, botId);
  } catch (error) {
    if (isGroupGone(error)) return fail('GROUP_MIGRATED');
    throw error;
  }
  if (member.status !== 'administrator' && member.status !== 'creator') {
    return fail('BOT_NOT_ADMIN');
  }
  if (member.status === 'administrator' && member.can_manage_topics !== true) {
    return fail('TOPICS_RIGHT_MISSING');
  }
  const owner = await accountRepository.findById(project.accountId);
  if (owner?.tgUserId === null || owner?.tgUserId === undefined || owner.tgUserId !== BigInt(fromId)) {
    return fail('OTHER_PERSON');
  }
  const occupied = await telegramConnectionRepository.findByGroupId(BigInt(chatId));
  if (occupied && occupied.projectId !== project.id) return fail('GROUP_TAKEN');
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
    if (!runtime) throw new Error('Group runtime is not set');
    runtime.setProjectGroup(project.id, chatId);
  } catch (error) {
    logger.error({ error, projectId: project.id, chatId }, 'Group saved, but the running bot was not updated');
    captureError(error, { action: 'setProjectGroup', projectId: project.id, chatId });
  }
  await finishLink(project, chatId);
  logger.info({ projectId: project.id, chatId }, 'Group linked');
  return null;
}

/** Каждый запрос нового кода заменяет предыдущий; 'ALREADY_LINKED' — группа уже привязана. */
export async function issueGroupCode(
  projectId: number
): Promise<{ code: string; expiresAt: Date } | 'ALREADY_LINKED'> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  if (!connection) throw new Error(`Project ${String(projectId)} has no Telegram connection`);
  if (connection.groupId !== null) return 'ALREADY_LINKED';
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    try {
      await telegramConnectionRepository.setLinkCode(projectId, code, expiresAt);
      await getRedisClient().del(outcomeKey(projectId));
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

/** Повтор проверок после смены настроек группы; команда снова не нужна. */
export async function retryGroupCheck(project: Project): Promise<GroupRefusal | null> {
  const failure = await readFailure(project.id);
  if (!failure) return null;
  const bot = runtime?.getProjectBot(project.id);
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
