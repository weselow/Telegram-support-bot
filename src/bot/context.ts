import type { Context } from 'grammy';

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
