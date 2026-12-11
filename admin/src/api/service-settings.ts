import { apiRequest } from './client'

/** Значения общих подстановок {service} и {help}; пусто — подстановка уходит из текста */
export interface ServiceSubstitutions {
  service: string
  help: string
}

/** Текст для посетителя по умолчанию для всех проектов */
export interface ServiceText {
  /** Точечный ключ текста, например 'onboarding.askPhoneNew' */
  key: string
  /** Текст сервиса; не менялся — исходный */
  text: string
  /** Исходный текст: к нему возвращает пустое поле */
  defaultText: string
  /** В скольких проектах владелец написал свой текст: туда правка сервиса не дойдёт */
  customProjects: number
}

export interface ServiceSettingsView {
  substitutions: ServiceSubstitutions
  texts: ServiceText[]
  projectCount: number
}

export interface ServiceSettingsInput {
  substitutions: ServiceSubstitutions
  /** Тексты по ключам; пустой — вернуть исходный */
  texts: Record<string, string>
}

/** Длина текста и значения подстановки; сервер проверяет то же */
export const SERVICE_TEXT_MAX_LENGTH = 1000
export const SUBSTITUTION_MAX_LENGTH = 100

const PATH = '/api/admin/service/settings'

/** Подстановки и тексты сервиса; не владельцу сервиса — ApiError 404 */
export function getServiceSettings(signal?: AbortSignal): Promise<ServiceSettingsView> {
  return apiRequest<ServiceSettingsView>(PATH, signal ? { signal } : {})
}

/**
 * Сохранить целиком. Ошибки: 400 UNKNOWN_PLACEHOLDERS — подстановка не из
 * списка; 400 INVALID_SERVICE_SETTINGS — поле не годится (длина, невидимые знаки).
 */
export function saveServiceSettings(input: ServiceSettingsInput): Promise<ServiceSettingsView> {
  return apiRequest<ServiceSettingsView>(PATH, { method: 'PUT', body: input })
}
