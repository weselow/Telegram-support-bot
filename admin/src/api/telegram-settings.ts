import { apiRequest } from './client'
import type { GroupError } from './wizard'

export interface TelegramSettings {
  relink: { code: string; expiresAt: string | null; error: GroupError | null } | null
  bot: {
    name: string | null
    username: string
    status: 'ACTIVE' | 'GROUP_LOST' | 'TOKEN_REVOKED'
    statusChangedAt: string | null
    connectedAt: string
  } | null
  group: {
    title: string | null
    linkedAt: string | null
    linkedBy: { name: string | null; username: string | null } | null
    rights: 'ok' | 'not-admin' | 'no-topics-right' | 'not-in-group' | null
    checkedAt: string | null
  } | null
}

function path(projectId: string) {
  return `/api/admin/projects/${encodeURIComponent(projectId)}/telegram`
}

export function getTelegramSettings(
  projectId: string,
  signal: AbortSignal
): Promise<TelegramSettings> {
  return apiRequest(path(projectId), { signal })
}

export function checkTelegramSettings(projectId: string): Promise<TelegramSettings> {
  return apiRequest(`${path(projectId)}/check`, { method: 'POST' })
}

export function replaceTelegramToken(projectId: string, token: string): Promise<TelegramSettings> {
  return apiRequest(`${path(projectId)}/token`, { method: 'PUT', body: { token } })
}

export function newTelegramGroupCode(projectId: string): Promise<TelegramSettings> {
  return apiRequest(`${path(projectId)}/group/code`, { method: 'POST' })
}

export function cancelTelegramGroupCode(projectId: string): Promise<TelegramSettings> {
  return apiRequest(`${path(projectId)}/group/code`, { method: 'DELETE' })
}
