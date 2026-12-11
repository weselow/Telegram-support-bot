import { apiRequest } from './client'

/** Предел ответа на кнопку: столько знаков Telegram показывает подсказкой; сервер проверяет то же */
export const CALLBACK_TEXT_MAX_LENGTH = 200

/** Один текст вкладки «Тексты» */
export interface ProjectText {
  /** Точечный ключ текста, например 'onboarding.askPhoneNew' */
  key: string
  /** Группа экрана: «Приветствие», «Просьба оставить телефон»… */
  group: string
  /** Свои текст проекта; своего нет — текст по умолчанию */
  text: string
  /** Текст по умолчанию — текст сервиса: вернётся, когда удалить свой текст */
  defaultText: string
  /** У проекта есть свой текст по ключу */
  changed: boolean
}

export interface ProjectTextsView {
  texts: ProjectText[]
}

function textsPath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/texts`
}

/** Вкладка «Тексты»; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function getProjectTexts(projectId: string, signal?: AbortSignal): Promise<ProjectTextsView> {
  return apiRequest<ProjectTextsView>(textsPath(projectId), signal ? { signal } : {})
}

/**
 * Сохранить изменённые тексты: пустая строка убирает свой текст проекта.
 * Ошибки: 400 UNKNOWN_PLACEHOLDERS — подстановка не из списка; 400 BROKEN_PROJECT_TEXTS —
 * незакрытая скобка, текст из одних подстановок, длинный ответ на кнопку;
 * 400 INVALID_PROJECT_TEXTS — поле не годится; 404 PROJECT_NOT_FOUND.
 */
export function saveProjectTexts(
  projectId: string,
  texts: Record<string, string>,
): Promise<ProjectTextsView> {
  return apiRequest<ProjectTextsView>(textsPath(projectId), { method: 'PUT', body: { texts } })
}
