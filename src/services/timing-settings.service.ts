/**
 * Вкладка «Сроки» кабинета: три срока напоминаний SLA, срок автозакрытия,
 * часовой пояс и получатель «сообщения старшему». Хранится в столбцах проекта;
 * NULL — значение сервиса по умолчанию (config/settings.json), у получателя —
 * владелец аккаунта.
 *
 * Новые сроки действуют на обращения, открытые после сохранения: задачи, уже
 * стоящие в очереди, сработают со старым сроком (см. getProjectSettings).
 *
 * Готов ли человек получать личные сообщения: бот может написать первым только
 * тому, кто сам нажал у него «Старт». Узнать это можно только попыткой — бот
 * проекта шлёт этому человеку действие «печатает» (sendChatAction). Отказ
 * Telegram 403 или 400 — не готов; другой сбой или бот не запущен — неизвестно.
 */

import { GrammyError, type Api } from 'grammy';
import type { Account, Project } from '../generated/prisma/client.js';
import { getProjectBot, getSupportDesk } from '../bot/bot-registry.js';
import { defaultSettings, isValidTimeZone, resolveProjectSettings } from '../config/settings.js';
import { captureError } from '../config/sentry.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { logger } from '../utils/logger.js';
import { getGroupAdmins } from './group.service.js';
import { escalationRecipientOf } from './project-settings.service.js';

/** Самый долгий срок напоминания: неделя */
export const MAX_REMINDER_MINUTES = 7 * 24 * 60;
/** Самый долгий срок автозакрытия: год */
export const MAX_AUTOCLOSE_DAYS = 365;

/** Сроки и получатель в том виде, в каком их видит и присылает кабинет */
export interface TimingSettings {
  firstReminderMinutes: number;
  secondReminderMinutes: number;
  escalationMinutes: number;
  autocloseDays: number;
  /** Имя часового пояса IANA */
  timezone: string;
  /** Telegram-номер старшего строкой; null — старший не известен (бот пишет всем администраторам группы) */
  escalationTgUserId: string | null;
}

export type TimingDefaults = Omit<TimingSettings, 'escalationTgUserId'>;

/** Кого можно выбрать старшим: владелец аккаунта и администраторы группы поддержки */
export interface SeniorCandidate {
  tgUserId: string;
  name: string | null;
  username: string | null;
  /** Владелец аккаунта — старший по умолчанию */
  isOwner: boolean;
  /** Администратор группы поддержки сейчас */
  inGroup: boolean;
  /** Бот может написать ему лично; null — проверить не удалось */
  canMessage: boolean | null;
}

export interface TimingView {
  settings: TimingSettings;
  defaults: TimingDefaults;
  seniors: SeniorCandidate[];
  /** @имя бота проекта без @; null — бот не подключён */
  botUsername: string | null;
}

export type TimingRefusal = 'invalid' | 'order' | 'unknown-senior';

const TELEGRAM_ID_PATTERN = /^[1-9]\d{0,15}$/;

function wholeInRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function field(body: object, name: string): unknown {
  return (body as Record<string, unknown>)[name];
}

/**
 * Тело PUT вкладки «Сроки»: целые сроки от 1, первое < второе < старшему,
 * часовой пояс — имя IANA, получатель — Telegram-номер строкой или null.
 * Принадлежность получателя проекту проверяет saveTimingSettings.
 */
export function parseTimingSettings(body: unknown): TimingSettings | { error: TimingRefusal } {
  if (typeof body !== 'object' || body === null) {
    return { error: 'invalid' };
  }
  const first = field(body, 'firstReminderMinutes');
  const second = field(body, 'secondReminderMinutes');
  const escalation = field(body, 'escalationMinutes');
  const autoclose = field(body, 'autocloseDays');
  const timezone = field(body, 'timezone');
  const senior = field(body, 'escalationTgUserId');
  if (
    !wholeInRange(first, MAX_REMINDER_MINUTES) ||
    !wholeInRange(second, MAX_REMINDER_MINUTES) ||
    !wholeInRange(escalation, MAX_REMINDER_MINUTES) ||
    !wholeInRange(autoclose, MAX_AUTOCLOSE_DAYS) ||
    typeof timezone !== 'string' ||
    timezone === '' ||
    !isValidTimeZone(timezone) ||
    !(senior === null || (typeof senior === 'string' && TELEGRAM_ID_PATTERN.test(senior)))
  ) {
    return { error: 'invalid' };
  }
  if (!(first < second && second < escalation)) {
    return { error: 'order' };
  }
  return {
    firstReminderMinutes: first,
    secondReminderMinutes: second,
    escalationMinutes: escalation,
    autocloseDays: autoclose,
    timezone,
    escalationTgUserId: senior,
  };
}

const TIMING_DEFAULTS: TimingDefaults = {
  firstReminderMinutes: defaultSettings.sla.firstReminderMinutes,
  secondReminderMinutes: defaultSettings.sla.secondReminderMinutes,
  escalationMinutes: defaultSettings.sla.escalationMinutes,
  autocloseDays: defaultSettings.autoclose.days,
  timezone: defaultSettings.timezone,
};

/** Может ли бот написать человеку лично; null — проверить не удалось */
async function canBotMessage(api: Api, tgUserId: string, projectId: number): Promise<boolean | null> {
  try {
    await api.sendChatAction(Number(tgUserId), 'typing');
    return true;
  } catch (error) {
    // 403 — человек не нажимал «Старт» или остановил бота; 400 — бот его не знает
    if (error instanceof GrammyError && (error.error_code === 403 || error.error_code === 400)) {
      return false;
    }
    logger.warn({ error, projectId, tgUserId }, 'Cannot check whether the bot may message a senior');
    return null;
  }
}

/** Администраторы группы; группа недоступна — пусто, без отказа всему экрану */
async function groupAdminsOf(projectId: number) {
  const desk = getSupportDesk(projectId);
  if (desk === null) {
    return [];
  }
  try {
    return await getGroupAdmins(desk);
  } catch (error) {
    logger.error({ error, projectId }, 'Cannot read group admins for the timing settings');
    captureError(error, { action: 'getTimingGroupAdmins', projectId });
    return [];
  }
}

/** Кандидаты в старшие без проверки, может ли бот им писать */
async function seniorsOf(
  project: Project,
  account: Account
): Promise<Omit<SeniorCandidate, 'canMessage'>[]> {
  const admins = await groupAdminsOf(project.id);
  const adminIds = new Set(admins.map((admin) => String(admin.userId)));
  const ownerId = account.tgUserId === null ? null : String(account.tgUserId);
  const seniors: Omit<SeniorCandidate, 'canMessage'>[] = [];
  if (ownerId !== null) {
    seniors.push({
      tgUserId: ownerId,
      name: account.name,
      username: account.tgUsername,
      isOwner: true,
      inGroup: adminIds.has(ownerId),
    });
  }
  for (const admin of admins) {
    const id = String(admin.userId);
    if (id !== ownerId) {
      seniors.push({
        tgUserId: id,
        name: admin.firstName,
        username: admin.username ?? null,
        isOwner: false,
        inGroup: true,
      });
    }
  }
  // Выбранный раньше человек ушёл из администраторов — он остаётся в списке, чтобы экран показал выбор
  const chosen = project.escalationTgUserId === null ? null : String(project.escalationTgUserId);
  if (chosen !== null && !seniors.some((senior) => senior.tgUserId === chosen)) {
    seniors.push({ tgUserId: chosen, name: null, username: null, isOwner: false, inGroup: false });
  }
  return seniors;
}

/** Вкладка «Сроки»: действующие значения, значения по умолчанию и кандидаты в старшие */
async function buildView(project: Project, account: Account): Promise<TimingView> {
  const settings = resolveProjectSettings(project);
  const seniors = await seniorsOf(project, account);
  const api = getProjectBot(project.id)?.api ?? null;
  const checked = await Promise.all(
    seniors.map(async (senior) => ({
      ...senior,
      canMessage: api === null ? null : await canBotMessage(api, senior.tgUserId, project.id),
    }))
  );
  const links = await projectRepository.findWithLinksById(project.id);
  const recipient = escalationRecipientOf(project, account);
  return {
    settings: {
      firstReminderMinutes: settings.sla.firstReminderMinutes,
      secondReminderMinutes: settings.sla.secondReminderMinutes,
      escalationMinutes: settings.sla.escalationMinutes,
      autocloseDays: settings.autoclose.days,
      timezone: settings.timezone,
      escalationTgUserId: recipient === null ? null : String(recipient),
    },
    defaults: TIMING_DEFAULTS,
    seniors: checked,
    botUsername: links?.telegramConnection?.botUsername ?? null,
  };
}

export const getTimingView = buildView;

/**
 * Сохранить сроки, часовой пояс и старшего. Старший — владелец аккаунта или
 * администратор группы поддержки (или тот, кто уже выбран); иначе 'unknown-senior'.
 * Выбран владелец — записывается NULL: старшим останется владелец аккаунта.
 */
export async function saveTimingSettings(
  project: Project,
  account: Account,
  settings: TimingSettings
): Promise<TimingView | 'unknown-senior'> {
  const ownerId = account.tgUserId === null ? null : String(account.tgUserId);
  const senior = settings.escalationTgUserId;
  if (senior !== null && senior !== ownerId) {
    const seniors = await seniorsOf(project, account);
    if (!seniors.some((candidate) => candidate.tgUserId === senior)) {
      return 'unknown-senior';
    }
  }
  const updated = await projectRepository.updateTiming(project.id, {
    slaFirstReminderMinutes: settings.firstReminderMinutes,
    slaSecondReminderMinutes: settings.secondReminderMinutes,
    slaEscalationMinutes: settings.escalationMinutes,
    autocloseDays: settings.autocloseDays,
    timezone: settings.timezone,
    escalationTgUserId: senior === null || senior === ownerId ? null : BigInt(senior),
  });
  return buildView(updated, account);
}

/** «Вернуть значения по умолчанию»: все сроки, часовой пояс и старший — NULL */
export async function resetTimingSettings(project: Project, account: Account): Promise<TimingView> {
  const updated = await projectRepository.updateTiming(project.id, {
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    timezone: null,
    escalationTgUserId: null,
  });
  return buildView(updated, account);
}
