import { apiRequest } from './client'

/** Ссылка на служебного бота: по ней вход подтверждается в Telegram */
export interface LoginLink {
  link: string
  expiresInSeconds: number
}

/**
 * Что с входом: ждём нажатия, ссылку открыли, вход подтверждён, отклонён
 * («Это не я»), аккаунт закрыт, сбой или срок ссылки вышел
 */
export type LoginStatus =
  | 'waiting'
  | 'opened'
  | 'confirmed'
  | 'rejected'
  | 'blocked'
  | 'failed'
  | 'expired'

export function startLogin(): Promise<LoginLink> {
  return apiRequest<LoginLink>('/api/admin/auth/login', { method: 'POST' })
}

export async function getLoginStatus(signal?: AbortSignal): Promise<LoginStatus> {
  const data = await apiRequest<{ status: LoginStatus }>(
    '/api/admin/auth/login/status',
    signal ? { signal } : {},
  )
  return data.status
}

export async function logout(): Promise<void> {
  await apiRequest<null>('/api/admin/auth/logout', { method: 'POST' })
}
