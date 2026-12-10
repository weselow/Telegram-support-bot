import type { Context } from 'grammy';
import type { SupportDesk } from '../services/support-desk.js';
import { logger } from '../utils/logger.js';

/**
 * Проект, чей бот принял обновление. Кладётся в контекст до всех обработчиков
 * (registerHandlers в bot.ts): обработчик знает проект по экземпляру бота, а не
 * ищет его по номеру чата.
 */
export interface ProjectScope {
  projectId: number;
  connectionId: string;
  /** Группа поддержки проекта; null — группа не привязана */
  groupId: number | null;
}

export interface ProjectFlavor {
  project: Readonly<ProjectScope>;
}

/** Контекст обновления у всех обработчиков src/bot */
export type BotContext = Context & ProjectFlavor;

/** Стол поддержки проекта этого бота; null — у проекта нет группы поддержки */
export function supportDeskOf(ctx: BotContext): SupportDesk | null {
  const { projectId, groupId } = ctx.project;
  return groupId === null ? null : { api: ctx.api, projectId, groupId };
}

/**
 * Стол поддержки для обработчиков группы поддержки. Они получают обновления только
 * из группы проекта (isSupportGroup в bot.ts), поэтому группа у проекта есть;
 * нет — это ошибка регистрации обработчика, а не отказ посетителю.
 */
export function requireSupportDesk(ctx: BotContext): SupportDesk {
  const desk = supportDeskOf(ctx);
  if (desk === null) {
    throw new Error(
      `Support group handler called for project ${String(ctx.project.projectId)} without a group`
    );
  }
  return desk;
}

/**
 * Посетитель, найденный по номеру из кнопки, — посетитель проекта этого бота.
 * Чужой — то же, что не найден: бот не трогает обращения другого проекта.
 */
export function isVisitorOfBotProject(
  ctx: BotContext,
  visitor: { id: string; projectId: number }
): boolean {
  if (visitor.projectId === ctx.project.projectId) {
    return true;
  }
  logger.warn(
    { projectId: ctx.project.projectId, userId: visitor.id, visitorProjectId: visitor.projectId },
    'Button points to a visitor of another project'
  );
  return false;
}
