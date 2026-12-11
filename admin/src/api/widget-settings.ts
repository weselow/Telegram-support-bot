import { apiRequest } from './client'

export type WidgetPosition = 'right' | 'left'
export type WidgetVariant = 'auto' | 'modal' | 'drawer'

/** Вид виджета проекта, как его хранит сервер */
export interface WidgetSettings {
  /** true — имя и картинка оператора берутся у бота */
  useBotIdentity: boolean
  /** Своё имя оператора; действует при useBotIdentity = false */
  operatorName: string
  /** Цвет шапки и кнопки, #rrggbb */
  color: string
  position: WidgetPosition
  variant: WidgetVariant
  /** Первое сообщение в чате; пусто — стандартное приветствие проекта (defaultGreeting) */
  greeting: string
  sound: boolean
  notifications: boolean
  autoOpen: boolean
}

export interface WidgetSettingsView {
  settings: WidgetSettings
  /** Имя бота и адрес его картинки — для образца */
  bot: { name: string; avatarUrl: string }
  /** Стандартное приветствие проекта с подстановками — его получит посетитель при пустом greeting */
  defaultGreeting: string
}

function settingsPath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/widget-settings`
}

/** Настройки вида; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function getWidgetSettings(projectId: string, signal?: AbortSignal): Promise<WidgetSettingsView> {
  return apiRequest<WidgetSettingsView>(settingsPath(projectId), signal ? { signal } : {})
}

/**
 * Сохранить настройки целиком. Ошибки: 400 INVALID_WIDGET_SETTINGS — поле не
 * годится; 404 PROJECT_NOT_FOUND — проекта нет или он чужой.
 */
export function saveWidgetSettings(projectId: string, settings: WidgetSettings): Promise<WidgetSettings> {
  return apiRequest<WidgetSettings>(settingsPath(projectId), { method: 'PUT', body: settings })
}
