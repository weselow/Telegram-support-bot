import { apiRequest } from './client'

export type LeadState = 'all' | 'new' | 'handled'

/** Лид — посетитель проекта с телефоном или Telegram */
export interface Lead {
  /** Номер посетителя; он же номер обращения в адресе /tickets/:ticketId */
  id: string
  /** Имя из Telegram; null — не знаем */
  name: string | null
  phone: string | null
  tgUserId: string | null
  tgUsername: string | null
  /** Адрес страницы сайта, откуда пришёл; null — не знаем или пришёл из Telegram */
  sourceUrl: string | null
  firstMessage: string | null
  /** Когда появился контакт, ISO; null — у старых записей */
  contactReceivedAt: string | null
  /** Когда отмечен обработанным, ISO; null — новый */
  handledAt: string | null
  createdAt: string
}

export interface LeadPage {
  leads: Lead[]
  /** Сколько всего подходит под отбор */
  total: number
  page: number
  pageSize: number
}

export interface LeadQuery {
  /** Поиск по имени, имени в Telegram и телефону */
  q: string
  state: LeadState
  page: number
}

function leadsPath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/leads`
}

function queryString({ q, state }: Pick<LeadQuery, 'q' | 'state'>, page?: number): string {
  const params = new URLSearchParams()
  if (q !== '') {
    params.set('q', q)
  }
  if (state !== 'all') {
    params.set('state', state)
  }
  if (page !== undefined && page > 1) {
    params.set('page', String(page))
  }
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

/** Страница лидов; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function listLeads(projectId: string, query: LeadQuery, signal?: AbortSignal): Promise<LeadPage> {
  return apiRequest<LeadPage>(
    `${leadsPath(projectId)}${queryString(query, query.page)}`,
    signal ? { signal } : {},
  )
}

/** Адрес выгрузки в CSV с тем же отбором, что на экране; файл отдаёт сам сервер */
export function leadsCsvUrl(projectId: string, query: Pick<LeadQuery, 'q' | 'state'>): string {
  return `${leadsPath(projectId)}.csv${queryString(query)}`
}

/**
 * Отметить лид обработанным или снять отметку. Ошибки: 404 LEAD_NOT_FOUND —
 * лида в проекте нет; 404 PROJECT_NOT_FOUND — проекта нет или он чужой.
 */
export function setLeadHandled(
  projectId: string,
  leadId: string,
  handled: boolean,
): Promise<{ id: string; handledAt: string | null }> {
  return apiRequest(`${leadsPath(projectId)}/${encodeURIComponent(leadId)}/handled`, {
    method: 'PUT',
    body: { handled },
  })
}
