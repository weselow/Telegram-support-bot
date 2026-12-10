import { apiRequest } from './client'
import type { AccountStatus } from './me'

/** Заявка на доступ: кто, какой сайт, что написал */
export interface Application {
  id: number
  tgUsername: string | null
  name: string | null
  requestSite: string | null
  requestNote: string | null
  createdAt: string
}

/** Аккаунт с доступом или с закрытым доступом, включая приглашённых, кто ещё не входил */
export interface ServiceAccount {
  id: number
  tgUsername: string | null
  name: string | null
  status: AccountStatus
  isServiceOwner: boolean
  projectCount: number
  projectLimit: number
  lastLoginAt: string | null
}

export interface ServiceAccounts {
  applications: Application[]
  accounts: ServiceAccount[]
}

/** Допустить, отклонить заявку, закрыть доступ, вернуть доступ */
export type AccessAction = 'approve' | 'reject' | 'block' | 'unblock'

export interface DecisionResult {
  accountId: number
  status: AccountStatus
  /** Служебный бот сообщил человеку о решении */
  notified: boolean
}

export interface InvitationResult {
  /** invited — новое приглашение; approved — человек уже входил, его заявка допущена */
  result: 'invited' | 'approved'
  accountId: number
  notified: boolean
}

export interface SubmittedApplication {
  requestSite: string
  requestNote: string | null
}

export function getServiceAccounts(): Promise<ServiceAccounts> {
  return apiRequest<ServiceAccounts>('/api/admin/service/accounts')
}

export function decideAccess(accountId: number, action: AccessAction): Promise<DecisionResult> {
  return apiRequest<DecisionResult>(`/api/admin/service/accounts/${String(accountId)}/${action}`, {
    method: 'POST',
  })
}

export function inviteByUsername(username: string): Promise<InvitationResult> {
  return apiRequest<InvitationResult>('/api/admin/service/invitations', {
    method: 'POST',
    body: { username },
  })
}

/** Заявка ещё не допущенного аккаунта; повторная заменяет прежнюю */
export function submitApplication(site: string, note: string): Promise<SubmittedApplication> {
  return apiRequest<SubmittedApplication>('/api/admin/application', {
    method: 'POST',
    body: { site, note },
  })
}
