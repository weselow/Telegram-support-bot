import type { Account, Project, TelegramConnectionStatus } from '../generated/prisma/client.js';
import { stopProjectBot } from '../bot/bot-registry.js';
import { DEFAULT_PROJECT_ID, projectLimitOf } from '../constants/project.js';
import { projectRepository, type ProjectWithLinks } from '../db/repositories/project.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { forgetWidgetProject } from '../http/utils/widget-project.js';
import { forgetProjectBotInfo } from './bot-info.service.js';
import { markStepDone, parseSiteDomains, type SiteForm } from './wizard.service.js';
import { toUnicodeHost } from '../utils/domain.js';
import { hasHiddenChars } from '../utils/hidden-chars.js';
import { logger } from '../utils/logger.js';

/** Проекты аккаунта для кабинета: список, один проект, создание с пределом, удаление */

/** Самое длинное название проекта, в знаках */
export const PROJECT_NAME_MAX_LENGTH = 100;

export interface ProjectConnectionView {
  status: TelegramConnectionStatus;
  hasGroup: boolean;
  botUsername: string;
}

/** Проект, каким его видит кабинет */
export interface ProjectView {
  id: number;
  name: string;
  /** Первый домен проекта для показа (кириллица — кириллицей); null — доменов нет */
  domain: string | null;
  /** Связка с Telegram; null — бот ещё не подключён */
  connection: ProjectConnectionView | null;
  /** Обращения проекта не в закрытом статусе */
  openTickets: number;
  /** false — проект удалить нельзя (DEFAULT_PROJECT_ID), кабинет не показывает кнопку */
  deletable: boolean;
}

export interface ProjectListResult {
  projects: ProjectView[];
  limit: { used: number; max: number };
}

/** Название из тела запроса: обрезано, 1..100 знаков, без управляющих; иначе null */
export function parseProjectName(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('name' in body)) {
    return null;
  }
  const raw: unknown = body.name;
  if (typeof raw !== 'string') {
    return null;
  }
  const name = raw.trim();
  // Знак — кодовая точка Юникода, как char_length в PostgreSQL
  const length = Array.from(name).length;
  if (length === 0 || length > PROJECT_NAME_MAX_LENGTH || hasHiddenChars(name)) {
    return null;
  }
  return name;
}

/** Почему форма сайта не принята */
export type SiteFormError = 'INVALID_NAME' | 'INVALID_DOMAIN';

/** Тело { name, domains } формы сайта (мастер, шаг 1); иначе — код отказа */
export function parseSiteForm(body: unknown): SiteForm | { error: SiteFormError } {
  const name = parseProjectName(body);
  if (name === null) {
    return { error: 'INVALID_NAME' };
  }
  const domains =
    typeof body === 'object' && body !== null && 'domains' in body
      ? parseSiteDomains(body.domains)
      : null;
  return domains === null ? { error: 'INVALID_DOMAIN' } : { name, domains };
}

function toView(project: ProjectWithLinks, openTickets: number): ProjectView {
  const connection = project.telegramConnection;
  const firstDomain = project.domains[0]?.domain;
  return {
    id: project.id,
    name: project.name,
    domain: firstDomain === undefined ? null : toUnicodeHost(firstDomain),
    connection: connection
      ? {
          status: connection.status,
          hasGroup: connection.groupId !== null,
          botUsername: connection.botUsername,
        }
      : null,
    openTickets,
    deletable: project.id !== DEFAULT_PROJECT_ID,
  };
}

export async function listAccountProjects(account: Account): Promise<ProjectListResult> {
  const projects = await projectRepository.findWithLinksByAccountId(account.id);
  const open = await userRepository.countOpenByProject(projects.map((project) => project.id));
  return {
    projects: projects.map((project) => toView(project, open.get(project.id) ?? 0)),
    limit: { used: projects.length, max: projectLimitOf(account) },
  };
}

/** Один проект; null — его нет (принадлежность проверяет хук маршрута) */
export async function getProjectView(projectId: number): Promise<ProjectView | null> {
  const project = await projectRepository.findWithLinksById(projectId);
  if (!project) {
    return null;
  }
  const open = await userRepository.countOpenByProject([project.id]);
  return toView(project, open.get(project.id) ?? 0);
}

/**
 * Новый проект аккаунта из первого шага мастера: название и домены, шаг
 * «Сайт» сразу отмечен пройденным. null — предел числа проектов достигнут.
 */
export async function createAccountProject(
  accountId: number,
  site: SiteForm
): Promise<ProjectView | null> {
  const project = await projectRepository.createWithinLimit(
    { accountId, ...site, wizardSteps: markStepDone({}, 'site') },
    projectLimitOf
  );
  if (!project) {
    logger.info({ accountId }, 'Project not created: limit reached');
    return null;
  }
  logger.info(
    { accountId, projectId: project.id, domains: site.domains.length },
    'Project created'
  );
  // Основной адрес — первый введённый (position 0)
  const firstDomain = site.domains[0];
  return {
    id: project.id,
    name: project.name,
    domain: firstDomain === undefined ? null : toUnicodeHost(firstDomain),
    connection: null,
    openTickets: 0,
    deletable: project.id !== DEFAULT_PROJECT_ID,
  };
}

/** Исход удаления проекта */
export type DeleteProjectResult = 'deleted' | 'protected' | 'name-mismatch' | 'not-found';

/** Название-подтверждение из тела запроса { confirmName }, обрезанное; иначе null */
function parseConfirmName(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('confirmName' in body)) {
    return null;
  }
  const raw: unknown = body.confirmName;
  return typeof raw === 'string' ? raw.trim() : null;
}

/**
 * Удалить проект аккаунта (принадлежность проверяет хук маршрута). Порядок:
 * остановить бота (снять webhook), удалить проект каскадом, забыть кэши
 * проекта. Сбой базы после остановки бота пробрасывается: бот уже остановлен,
 * повтор запроса доводит удаление. Темы в группе Telegram не трогаются.
 *
 * @param body - тело запроса: { confirmName } должно совпасть с названием проекта
 */
export async function deleteAccountProject(
  project: Project,
  body: unknown
): Promise<DeleteProjectResult> {
  const context = { accountId: project.accountId, projectId: project.id };
  // Пока жива константа, на проекте №1 держатся старые сайты и боевой бот
  if (project.id === DEFAULT_PROJECT_ID) {
    logger.warn(context, 'Project not deleted: protected');
    return 'protected';
  }
  if (parseConfirmName(body) !== project.name) {
    logger.info(context, 'Project not deleted: confirm name mismatch');
    return 'name-mismatch';
  }
  await stopProjectBot(project.id);
  const users = await projectRepository.deleteWithTickets(project.id);
  if (users === null) {
    logger.info(context, 'Project not deleted: already gone');
    return 'not-found';
  }
  forgetProjectBotInfo(project.id);
  forgetWidgetProject(project.publicKey, project.id);
  logger.info({ ...context, users }, 'Project deleted');
  return 'deleted';
}
