import { apiRequest } from './client'

/** service_owner — владелец сервиса; owner — владелец проектов */
export type AdminRole = 'service_owner' | 'owner'

export type AccountStatus = 'PENDING' | 'APPROVED' | 'BLOCKED'

export interface Me {
  account: {
    id: number
    tgUserId: string | null
    tgUsername: string | null
    name: string | null
    status: AccountStatus
    lastLoginAt: string | null
  }
  role: AdminRole
}

export function getMe(): Promise<Me> {
  return apiRequest<Me>('/api/admin/me')
}
