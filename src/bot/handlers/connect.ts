import { randomInt } from 'node:crypto';
import type { Api } from 'grammy';
import type { Project } from '../../generated/prisma/client.js';
import { setProjectGroup, getProjectBot } from '../bot-registry.js';
import type { BotContext } from '../context.js';
import { getRedisClient } from '../../config/redis-client.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { logger } from '../../utils/logger.js';
import { markStepDone, readWizardMarks } from '../../services/wizard.service.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_TTL_MS = 15 * 60_000;
const OUTCOME_TTL_SECONDS = 15 * 60;
const CODE_PATTERN = /^\/connect(?:@[A-Za-z0-9_]+)?\s+([A-HJ-KM-NP-Z2-9]{8})\s*$/i;

export type GroupRefusal =
  | 'BASIC_GROUP'
  | 'TOPICS_DISABLED'
  | 'BOT_NOT_ADMIN'
  | 'TOPICS_RIGHT_MISSING'
  | 'OTHER_PERSON'
  | 'GROUP_TAKEN';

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

interface GroupCheck {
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
  return raw === null ? null : JSON.parse(raw) as FailedOutcome;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

/** Проверки группы в порядке макета; null — группа подключена. */
export async function checkGroupLink(check: GroupCheck): Promise<GroupRefusal | null> {
  const { project, chatId, chatType, fromId, botId, api } = check;
  const fail = (code: GroupRefusal) => saveFailure(project.id, code, chatId, fromId);
  if (chatType === 'group') return fail('BASIC_GROUP');
  const chat = await api.getChat(chatId);
  if (chat.type === 'group') return fail('BASIC_GROUP');
  if (chat.type !== 'supergroup' || !chat.is_forum) {
    return fail('TOPICS_DISABLED');
  }
  const member = await api.getChatMember(chatId, botId);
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
      groupId: BigInt(chatId), groupTitle: chat.title, groupLinkedByTgUserId: BigInt(fromId),
    });
  } catch (error) {
    if (isUniqueViolation(error)) return fail('GROUP_TAKEN');
    throw error;
  }
  await telegramConnectionRepository.clearLinkCode(project.id);
  await projectRepository.updateWizardSteps(
    project.id, markStepDone(readWizardMarks(project.wizardSteps), 'group')
  );
  setProjectGroup(project.id, chatId);
  await getRedisClient().del(outcomeKey(project.id));
  logger.info({ projectId: project.id, chatId }, 'Group linked');
  return null;
}

/** Каждый запрос нового кода заменяет предыдущий. */
export async function issueGroupCode(projectId: number): Promise<{ code: string; expiresAt: Date }> {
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
  const bot = getProjectBot(project.id);
  if (!bot?.botInfo) throw new Error(`Bot of project ${String(project.id)} is not running`);
  const chat = await bot.api.getChat(failure.chatId);
  if (chat.type !== 'group' && chat.type !== 'supergroup') return 'BASIC_GROUP';
  return checkGroupLink({
    project, chatId: failure.chatId, chatType: chat.type,
    fromId: failure.fromId, botId: bot.botInfo.id, api: bot.api,
  });
}

/** /connect КОД принимается и из ещё не привязанной группы. */
export async function connectHandler(ctx: BotContext): Promise<void> {
  const text = ctx.message?.text ?? '';
  const code = CODE_PATTERN.exec(text)?.[1]?.toUpperCase();
  if (!code || !ctx.from || !ctx.chat) {
    await ctx.reply('Неверный код. Получите новый код в кабинете.');
    return;
  }
  const connection = await telegramConnectionRepository.findByLinkCode(code);
  if (!connection || connection.projectId !== ctx.project.projectId) {
    await ctx.reply('Неверный код. Получите новый код в кабинете.');
    return;
  }
  if (!connection.linkCodeExpiresAt || connection.linkCodeExpiresAt.getTime() <= Date.now()) {
    await ctx.reply('Код устарел. Получите новый код в кабинете.');
    return;
  }
  const project = await projectRepository.findById(connection.projectId);
  if (!project || (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')) return;
  const result = await checkGroupLink({
    project, chatId: ctx.chat.id, chatType: ctx.chat.type,
    fromId: ctx.from.id, botId: ctx.me.id, api: ctx.api,
  });
  if (result === null) await ctx.reply('Группа подключена к проекту.');
}
