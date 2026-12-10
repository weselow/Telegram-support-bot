import { apiRequest } from './client'
import type { SiteForm } from './wizard'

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
  /** false — проект удалить нельзя (первый проект сервиса), кнопки удаления нет */
  deletable: boolean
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
 * Удалить проект целиком. confirmName — название проекта, как его ввёл
 * человек. Ошибки: 400 CONFIRM_NAME_MISMATCH — название не совпало;
 * 409 PROJECT_PROTECTED — проект удалить нельзя; 404 PROJECT_NOT_FOUND — его уже нет.
 */
export async function deleteProject(projectId: number, confirmName: string): Promise<void> {
  await apiRequest<{ id: number }>(`${PROJECTS_PATH}/${String(projectId)}`, {
    method: 'DELETE',
    body: { confirmName },
  })
}

/**
 * Новый проект из первого шага мастера: название и домены, шаг «Сайт» сразу
 * пройден. Ошибки: 400 INVALID_NAME — название пустое, длиннее 100 знаков или с
 * управляющими знаками; 400 INVALID_DOMAIN — адрес не похож на адрес сайта;
 * 409 PROJECT_LIMIT_REACHED — предел аккаунта занят.
 */
export function createProject(site: SiteForm): Promise<ProjectSummary> {
  return apiRequest<ProjectSummary>(PROJECTS_PATH, { method: 'POST', body: site })
}
