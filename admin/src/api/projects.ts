import { apiRequest } from './client'

/** Состояние связки проекта с Telegram */
export type ConnectionStatus = 'ACTIVE' | 'TOKEN_REVOKED' | 'GROUP_LOST'

export interface ProjectConnection {
  status: ConnectionStatus
  /** Группа поддержки привязана */
  hasGroup: boolean
  botUsername: string
}

/** Проект, как его отдаёт сервер: в списке и по одному */
export interface ProjectSummary {
  id: number
  name: string
  /** Первый домен проекта; null — доменов нет */
  domain: string | null
  /** Связка с Telegram; null — бот ещё не подключён */
  connection: ProjectConnection | null
  /** Обращения не в закрытом статусе */
  openTickets: number
}

export interface ProjectList {
  projects: ProjectSummary[]
  /** Сколько проектов занято и сколько разрешено аккаунту */
  limit: { used: number; max: number }
}

const PROJECTS_PATH = '/api/admin/projects'

export function listProjects(signal?: AbortSignal): Promise<ProjectList> {
  return apiRequest<ProjectList>(PROJECTS_PATH, signal ? { signal } : {})
}

/** Один проект; чужой или несуществующий — ApiError 404 PROJECT_NOT_FOUND */
export function getProject(projectId: number | string, signal?: AbortSignal): Promise<ProjectSummary> {
  return apiRequest<ProjectSummary>(`${PROJECTS_PATH}/${encodeURIComponent(String(projectId))}`, signal ? { signal } : {})
}

/**
 * Новый проект. Ошибки: 400 INVALID_NAME — название пустое, длиннее 100 знаков
 * или с управляющими знаками; 409 PROJECT_LIMIT_REACHED — предел аккаунта занят.
 */
export function createProject(name: string): Promise<ProjectSummary> {
  return apiRequest<ProjectSummary>(PROJECTS_PATH, { method: 'POST', body: { name } })
}
