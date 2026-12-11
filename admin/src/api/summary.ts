import { apiRequest } from './client'
import type { ConnectionStatus } from './projects'

export type SummaryPeriod = '7d' | '30d'
export interface SummaryEvent {
  id: string
  message: string
  severity: 'INFO' | 'WARNING' | 'ERROR'
  repeatCount: number
  lastOccurredAt: string
}
export interface Summary {
  period: SummaryPeriod
  timezone: string
  tickets: number
  newLeads: number
  openNow: number
  avgFirstReplySeconds: number | null
  answeredBeforeReminderShare: number | null
  undelivered: number
  previous: { tickets: number; newLeads: number }
  days: { date: string; tickets: number }[]
  connection: { status: ConnectionStatus; statusChangedAt: string | null } | null
  widget: { lastSeenAt: string | null }
  lastEvents: SummaryEvent[]
}

/** Числа и состояние связей проекта; даты графика — в часовом поясе проекта. */
export function getSummary(projectId: string, period: SummaryPeriod, signal?: AbortSignal): Promise<Summary> {
  return apiRequest(`/api/admin/projects/${encodeURIComponent(projectId)}/summary?period=${period}`, signal ? { signal } : {})
}
