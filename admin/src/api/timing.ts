import { apiRequest } from './client'

/** Сроки, часовой пояс и старший проекта, как их хранит сервер */
export interface TimingSettings {
  firstReminderMinutes: number
  secondReminderMinutes: number
  escalationMinutes: number
  autocloseDays: number
  /** Имя часового пояса IANA, например Europe/Saratov */
  timezone: string
  /** Telegram-номер старшего; null — старший не известен, бот пишет всем администраторам группы */
  escalationTgUserId: string | null
}

export type TimingDefaults = Omit<TimingSettings, 'escalationTgUserId'>

/** Кого можно выбрать старшим */
export interface SeniorCandidate {
  tgUserId: string
  name: string | null
  username: string | null
  /** Владелец аккаунта — старший по умолчанию */
  isOwner: boolean
  /** Сейчас администратор группы поддержки */
  inGroup: boolean
  /** Бот может написать ему лично; null — проверить не удалось */
  canMessage: boolean | null
}

export interface TimingView {
  settings: TimingSettings
  defaults: TimingDefaults
  seniors: SeniorCandidate[]
  /** Имя бота проекта без @; null — бот не подключён */
  botUsername: string | null
}

function timingPath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/timing`
}

/** Вкладка «Сроки»; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function getTiming(projectId: string, signal?: AbortSignal): Promise<TimingView> {
  return apiRequest<TimingView>(timingPath(projectId), signal ? { signal } : {})
}

/**
 * Сохранить всё сразу. Ошибки: 400 TIMING_ORDER — сроки не по порядку;
 * 400 INVALID_TIMING_SETTINGS — поле не годится; 400 UNKNOWN_SENIOR — старший не
 * владелец и не администратор группы; 404 PROJECT_NOT_FOUND.
 */
export function saveTiming(projectId: string, settings: TimingSettings): Promise<TimingView> {
  return apiRequest<TimingView>(timingPath(projectId), { method: 'PUT', body: settings })
}

/** Вернуть значения по умолчанию: сроки, часовой пояс и старший — как у сервиса */
export function resetTiming(projectId: string): Promise<TimingView> {
  return apiRequest<TimingView>(timingPath(projectId), { method: 'DELETE' })
}
