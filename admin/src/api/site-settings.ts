import { apiRequest } from './client'
import type { ProjectSummary } from './projects'
import type { SiteForm } from './wizard'

/** Домен проекта на вкладке «Сайт» */
export interface SiteDomain {
  /** Для показа: кириллица — кириллицей */
  domain: string
  /** Когда виджет в последний раз отмечался на этом домене; null — здесь ещё не открывали */
  lastSeenAt: string | null
}

/** Вкладка «Сайт», как её отдаёт сервер */
export interface SiteSettings {
  name: string
  /** Домены в том порядке, в каком их ввели */
  domains: SiteDomain[]
  /** Публичный ключ проекта — для строки вставки */
  publicKey: string
  /** Адрес скрипта виджета — для строки вставки */
  scriptUrl: string
  /** false — проект удалить нельзя (первый проект сервиса), кнопки удаления нет */
  deletable: boolean
  /** Проект для панели удаления */
  project: ProjectSummary
}

function sitePath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/site`
}

/** Вкладка «Сайт»; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function getSiteSettings(projectId: string, signal?: AbortSignal): Promise<SiteSettings> {
  return apiRequest<SiteSettings>(sitePath(projectId), signal ? { signal } : {})
}

/**
 * Сохранить название и домены. Домены становятся ровно присланными, в присланном
 * порядке. Ошибки: 400 INVALID_NAME — название пустое, длиннее 100 знаков или с
 * служебными символами; 400 INVALID_DOMAIN — хоть один адрес не похож на адрес
 * сайта; 404 PROJECT_NOT_FOUND.
 */
export function saveSiteSettings(projectId: string, site: SiteForm): Promise<SiteSettings> {
  return apiRequest<SiteSettings>(sitePath(projectId), { method: 'PUT', body: site })
}
