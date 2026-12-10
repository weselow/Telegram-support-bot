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
  /** Действующий предел: своё число или общий */
  projectLimit: number
  /** Своё число, заданное владельцем сервиса; null — действует общий */
  customProjectLimit: number | null
  lastLoginAt: string | null
}

export interface ServiceAccounts {
  applications: Application[]
  accounts: ServiceAccount[]
  /** Общий предел проектов — для аккаунтов без своего числа */
  defaultProjectLimit: number
}

/** Наибольшее своё число проектов аккаунта; сервер проверяет то же */
export const PROJECT_LIMIT_MAX = 100

export interface ProjectLimitResult {
  accountId: number
  projectLimit: number
  customProjectLimit: number | null
}

/** Допустить, отклонить заявку, закрыть доступ, вернуть доступ */
export type AccessAction = 'approve' | 'reject' | 'block' | 'unblock'

export interface DecisionResult {
  accountId: number
  status: AccountStatus
  /** Служебный бот сообщил человеку о решении */
  notified: boolean
}

/** Новое приглашение — аккаунт без Telegram-номера, его заберёт первый вход с этим @именем */
export interface InvitationResult {
  accountId: number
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

/** Своё число проектов аккаунта; null — вернуть общий предел */
export function setProjectLimit(accountId: number, projectLimit: number | null): Promise<ProjectLimitResult> {
  return apiRequest<ProjectLimitResult>(`/api/admin/service/accounts/${String(accountId)}`, {
    method: 'PATCH',
    body: { projectLimit },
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
