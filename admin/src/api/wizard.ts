import { apiRequest } from './client'

/** Шаги мастера подключения — те же имена, что в адресах /projects/:projectId/setup/<шаг> */
export type WizardStepName = 'site' | 'bot' | 'group' | 'snippet' | 'first-message'

/** Бот проекта: адрес без @ и имя; токен сервер не отдаёт */
export interface WizardBot {
  username: string
  name: string | null
}

/** Мастер проекта, как его отдаёт сервер */
export interface Wizard {
  projectId: number
  name: string
  /** Домены сайта для показа: кириллица — кириллицей */
  domains: string[]
  /** Какие шаги пройдены */
  steps: Record<WizardStepName, boolean>
  /** Шаг, с которого продолжать; null — все шаги пройдены */
  current: WizardStepName | null
  /** Бот проекта; null — токен ещё не сохранён */
  bot: WizardBot | null
}

/** Шаг «Сайт»: название проекта и адреса сайта, как их ввёл человек */
export interface SiteForm {
  name: string
  domains: string[]
}

function wizardPath(projectId: number | string): string {
  return `/api/admin/projects/${encodeURIComponent(String(projectId))}/wizard`
}

/** Мастер проекта; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function getWizard(projectId: number | string, signal?: AbortSignal): Promise<Wizard> {
  return apiRequest<Wizard>(wizardPath(projectId), signal ? { signal } : {})
}

/**
 * Сохранить шаг «Сайт» созданного проекта. Ошибки: 400 INVALID_NAME,
 * 400 INVALID_DOMAIN — хоть один адрес не похож на адрес сайта.
 */
export function saveWizardSite(projectId: number, site: SiteForm): Promise<Wizard> {
  return apiRequest<Wizard>(`${wizardPath(projectId)}/site`, { method: 'PUT', body: site })
}

/**
 * Сохранить шаг «Бот»: сервер проверяет токен у Telegram, сохраняет его
 * зашифрованным и подключает бота. Ошибки: 400 INVALID_TOKEN — не похоже на
 * токен, 400 TOKEN_REJECTED — Telegram не принял, 409 BOT_TAKEN — бот уже в
 * другом проекте, 502 TELEGRAM_UNAVAILABLE и WEBHOOK_FAILED — стоит повторить.
 */
export function saveWizardBot(projectId: number, token: string): Promise<Wizard> {
  return apiRequest<Wizard>(`${wizardPath(projectId)}/bot`, { method: 'PUT', body: { token } })
}

export type GroupError = 'BASIC_GROUP' | 'TOPICS_DISABLED' | 'BOT_NOT_ADMIN' | 'TOPICS_RIGHT_MISSING' | 'OTHER_PERSON' | 'GROUP_TAKEN' | 'GROUP_MIGRATED'

export interface WizardGroup {
  status: 'waiting' | 'failed' | 'connected'
  code: string | null
  expiresAt: string | null
  error: GroupError | null
  groupTitle: string | null
}

/** Шаг «Код на сайт»: ключ, адрес скрипта и последний сигнал виджета */
export interface WizardSnippet {
  publicKey: string
  scriptUrl: string
  /** Сайт, с которого виджет вышел на связь; null — сигнала нет */
  presence: { at: string; host: string } | null
  /** Сигнал пришёл с адреса из списка проекта */
  hostAllowed: boolean
  /** Последний адрес не из списка, с которого открывали виджет; null — не открывали */
  foreign: { at: string; host: string } | null
}

export function getWizardSnippet(projectId: number): Promise<WizardSnippet> {
  return apiRequest<WizardSnippet>(`${wizardPath(projectId)}/snippet`)
}

/** Шаг «Первое сообщение»: дошло ли сообщение с сайта до группы */
export interface WizardFirstMessage {
  state: 'waiting' | 'failed' | 'delivered'
  error?: string
}

export function getWizardFirstMessage(projectId: number): Promise<WizardFirstMessage> {
  return apiRequest<WizardFirstMessage>(`${wizardPath(projectId)}/first-message`)
}

export function getWizardGroup(projectId: number): Promise<WizardGroup> {
  return apiRequest<WizardGroup>(`${wizardPath(projectId)}/group`)
}

export function newWizardGroupCode(projectId: number): Promise<WizardGroup> {
  return apiRequest<WizardGroup>(`${wizardPath(projectId)}/group/code`, { method: 'POST' })
}

export function checkWizardGroup(projectId: number): Promise<WizardGroup> {
  return apiRequest<WizardGroup>(`${wizardPath(projectId)}/group/check`, { method: 'POST' })
}
