import { apiRequest } from './client'

/** Шаги мастера подключения — те же имена, что в адресах /projects/:projectId/setup/<шаг> */
export type WizardStepName = 'site' | 'bot' | 'group' | 'snippet' | 'first-message'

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
