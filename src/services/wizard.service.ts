import type { Prisma, Project } from '../generated/prisma/client.js';
import { projectDomainRepository } from '../db/repositories/project-domain.repository.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { toProjectDomain, toUnicodeHost } from '../utils/domain.js';
import { isOriginAllowedForProject } from '../utils/cors.js';
import { logger } from '../utils/logger.js';
import {
  getForeignWidgetHost,
  getWidgetPresence,
  type WidgetPresence,
} from './widget-presence.service.js';

/**
 * Мастер подключения проекта: шаги, их отметки в projects.wizard_steps и
 * первый шаг — название и домены сайта.
 *
 * Отметки хранятся объектом { <шаг>: <время, когда шаг пройден> }. Мастер
 * открывается на первом шаге без отметки — так брошенный мастер продолжается
 * с того же места.
 */

/** Шаги мастера по порядку; те же имена — последняя часть адреса в кабинете */
export const WIZARD_STEPS = ['site', 'bot', 'group', 'snippet', 'first-message'] as const;

export type WizardStep = (typeof WIZARD_STEPS)[number];

/** Отметки шагов: время прохождения шага (ISO) */
export type WizardMarks = Partial<Record<WizardStep, string>>;

/** Больше доменов у одного проекта не бывает: зеркала и магазин, а не каталог сайтов */
export const SITE_DOMAINS_MAX = 20;

/** Самое длинное имя узла в DNS */
const HOST_MAX_LENGTH = 253;
/** Часть имени узла: буквы, цифры и дефис не по краям, до 63 знаков */
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** Имя узла хотя бы из двух частей, уже в punycode и нижнем регистре */
const SITE_HOST_PATTERN = new RegExp(`^(?:${HOST_LABEL}\\.)+${HOST_LABEL}$`);
/** В последней части (зона) есть буква: 192.168.0.1 — не адрес сайта */
const ZONE_WITH_LETTER = /\.[a-z0-9-]*[a-z][a-z0-9-]*$/;

/**
 * Адрес сайта, как его ввёл человек, в том виде, в каком домен хранится
 * (toProjectDomain: без схемы, пути и порта, кириллица — в punycode); null —
 * это не адрес сайта: пробелы, нет точки, IP-адрес, недопустимые знаки.
 *
 * @example
 * toSiteDomain('https://Мебель-Дом.рф/catalog') → 'xn----itbbhbbqjm.xn--p1ai'
 * toSiteDomain('мебель дом сайт') → null
 */
export function toSiteDomain(entry: string): string | null {
  // Адрес, скопированный из браузера, может нести ?запрос или #якорь без пути
  const domain = toProjectDomain(entry.split(/[?#]/)[0] ?? '');
  if (
    domain === null ||
    domain.length > HOST_MAX_LENGTH ||
    !SITE_HOST_PATTERN.test(domain) ||
    !ZONE_WITH_LETTER.test(domain)
  ) {
    return null;
  }
  return domain;
}

/**
 * Домены сайта из тела запроса: массив строк, от 1 до SITE_DOMAINS_MAX, каждая —
 * адрес сайта. Повторы (в том числе кириллица и её punycode) схлопываются.
 * null — хоть одна запись не адрес сайта или список не того вида.
 */
export function parseSiteDomains(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > SITE_DOMAINS_MAX) {
    return null;
  }
  const domains = new Set<string>();
  for (const entry of value) {
    const domain = typeof entry === 'string' ? toSiteDomain(entry) : null;
    if (domain === null) {
      return null;
    }
    domains.add(domain);
  }
  return [...domains];
}

/** Отметки шагов из столбца wizard_steps; чужое и битое пропускается */
export function readWizardMarks(value: Prisma.JsonValue | null): WizardMarks {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const marks: WizardMarks = {};
  for (const step of WIZARD_STEPS) {
    const at = value[step];
    if (typeof at === 'string') {
      marks[step] = at;
    }
  }
  return marks;
}

/** Отметки с пройденным шагом; уже отмеченный шаг сохраняет первое время */
export function markStepDone(marks: WizardMarks, step: WizardStep, at = new Date()): WizardMarks {
  return { ...marks, [step]: marks[step] ?? at.toISOString() };
}

/** Отметки без шага: шаг снова не пройден */
export function unmarkStep(marks: WizardMarks, step: WizardStep): WizardMarks {
  const { [step]: _dropped, ...rest } = marks;
  return rest;
}

/** Бот проекта для показа: адрес и имя, без токена */
export interface WizardBot {
  username: string;
  name: string | null;
}

/** Мастер, каким его видит кабинет */
export interface WizardView {
  projectId: number;
  name: string;
  /** Домены сайта для показа: кириллица — кириллицей */
  domains: string[];
  /** Какие шаги пройдены */
  steps: Record<WizardStep, boolean>;
  /** Шаг, с которого продолжать; null — все шаги пройдены */
  current: WizardStep | null;
  /** Бот проекта; null — токен ещё не сохранён */
  bot: WizardBot | null;
}

/** Бот связки проекта; null — связки нет */
async function findWizardBot(projectId: number): Promise<WizardBot | null> {
  const connection = await telegramConnectionRepository.findByProjectId(projectId);
  return connection ? { username: connection.botUsername, name: connection.botName } : null;
}

function toWizardView(
  project: Pick<Project, 'id' | 'name' | 'wizardSteps'>,
  domains: readonly string[],
  bot: WizardBot | null
): WizardView {
  const marks = readWizardMarks(project.wizardSteps);
  const steps = Object.fromEntries(
    WIZARD_STEPS.map((step) => [step, marks[step] !== undefined])
  ) as Record<WizardStep, boolean>;
  return {
    projectId: project.id,
    name: project.name,
    domains: domains.map(toUnicodeHost),
    steps,
    current: WIZARD_STEPS.find((step) => !steps[step]) ?? null,
    bot,
  };
}

/** Мастер проекта (принадлежность проверяет хук маршрута) */
export async function getWizardView(project: Project): Promise<WizardView> {
  const [domains, bot] = await Promise.all([
    projectDomainRepository.findByProjectId(project.id),
    findWizardBot(project.id),
  ]);
  return toWizardView(
    project,
    domains.map((entry) => entry.domain),
    bot
  );
}

/** Сайт проекта: название и домены, уже проверенные (parseSiteForm) */
export interface SiteForm {
  name: string;
  /** Домены в хранимом виде (toSiteDomain) */
  domains: string[];
}

/**
 * Сохранить шаг «Сайт» созданного проекта: новое название, домены — ровно
 * присланные (лишние удаляются), шаг отмечается пройденным. Отметки
 * следующих шагов не трогаются. Виджет видит новые домены не позже чем через
 * 30 секунд (срок кэша widget-project.ts).
 */
export async function saveWizardSite(project: Project, site: SiteForm): Promise<WizardView> {
  const marks = markStepDone(readWizardMarks(project.wizardSteps), 'site');
  const updated = await projectRepository.updateSite(project.id, { ...site, wizardSteps: marks });
  logger.info(
    { accountId: project.accountId, projectId: project.id, domains: site.domains.length },
    'Wizard site step saved'
  );
  // Порядок ввода — тот же, что при чтении из базы (findByProjectId, position)
  return toWizardView(updated, site.domains, await findWizardBot(project.id));
}

/** Шаг «Код на сайт»: ключ, адрес скрипта и сигнал виджета */
export interface WizardSnippet {
  publicKey: string;
  scriptUrl: string;
  /** Последний сигнал «я на связи»; null — сигнала нет (или Redis не ответил) */
  presence: WidgetPresence | null;
  /** Сигнал пришёл с адреса из списка проекта */
  hostAllowed: boolean;
  /** Последний адрес не из списка, с которого открывали виджет; null — не открывали */
  foreign: WidgetPresence | null;
}

async function readSignal(
  projectId: number,
  read: (projectId: number) => Promise<WidgetPresence | null>
): Promise<WidgetPresence | null> {
  try {
    return await read(projectId);
  } catch (error) {
    logger.warn({ error, projectId }, 'Wizard snippet: widget signal unavailable');
    return null;
  }
}

/**
 * Состояние шага «Код на сайт». Шаг отмечается пройденным, когда сигнал
 * пришёл с адреса проекта. Отметка потом не снимается: смена доменов её не
 * трогает, адрес не из списка только даёт предупреждение. Сбой Redis —
 * сигнала нет, а не ошибка: страница продолжает ждать.
 */
export async function getSnippetState(project: Project, scriptUrl: string): Promise<WizardSnippet> {
  const presence = await readSignal(project.id, getWidgetPresence);
  const foreign = await readSignal(project.id, getForeignWidgetHost);
  let hostAllowed = false;
  if (presence !== null) {
    const domains = await projectDomainRepository.findByProjectId(project.id);
    hostAllowed = isOriginAllowedForProject(`https://${presence.host}`, {
      allowAnyOrigin: project.allowAnyOrigin,
      domains: domains.map((entry) => entry.domain),
    });
  }
  const marks = readWizardMarks(project.wizardSteps);
  if (hostAllowed && marks.snippet === undefined) {
    await projectRepository.updateWizardSteps(project.id, markStepDone(marks, 'snippet'));
  }
  return { publicKey: project.publicKey, scriptUrl, presence, hostAllowed, foreign };
}

/** Шаг «Первое сообщение» */
export interface WizardFirstMessage {
  state: 'waiting' | 'failed' | 'delivered';
  /** Причина, по которой сообщение не дошло */
  error?: string;
}

/** Состояние шага «Первое сообщение»; доставленное сообщение отмечает шаг пройденным */
export async function getFirstMessageState(project: Project): Promise<WizardFirstMessage> {
  const found = await messageRepository.findFirstWebVisitorDelivery(project.id);
  if (found === null) {
    return { state: 'waiting' };
  }
  if (found.deliveryStatus === 'FAILED') {
    return found.deliveryError === null
      ? { state: 'failed' }
      : { state: 'failed', error: found.deliveryError };
  }
  const marks = readWizardMarks(project.wizardSteps);
  if (marks['first-message'] === undefined) {
    await projectRepository.updateWizardSteps(project.id, markStepDone(marks, 'first-message'));
  }
  return { state: 'delivered' };
}
