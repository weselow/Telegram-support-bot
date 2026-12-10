import type { Context } from 'grammy';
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
