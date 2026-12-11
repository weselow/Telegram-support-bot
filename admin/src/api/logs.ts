import { apiRequest } from './client'

/** Важность записи журнала: событие, предупреждение, ошибка */
export type LogSeverity = 'INFO' | 'WARNING' | 'ERROR'
/** Вид записи: с чем произошло */
export type LogKind = 'BOT' | 'GROUP' | 'WIDGET' | 'DELIVERY' | 'SETTINGS'
/** Период: с полуночи по поясу проекта, последние 7 или 30 суток */
export type LogPeriod = 'today' | '7d' | '30d'

export interface LogItem {
  id: string
  severity: LogSeverity
  kind: LogKind
  /** Вид ошибки или события; повторённое событие сворачивается в ту же запись */
  code: string
  /** Текст записи для владельца */
  message: string
  /** Сколько раз событие повторилось подряд; 1 — было один раз */
  repeatCount: number
  /** Когда событие произошло в последний раз (ISO) */
  lastOccurredAt: string
  /** Обращение, к которому относится запись; null — запись не про обращение */
  userId: string | null
}

export interface LogPage {
  items: LogItem[]
  /** Сколько всего подходит под отбор */
  total: number
  page: number
  pageSize: number
  /** Сколько ошибок за период — для подписи и сообщения «ошибок не было»; отбор по важности и виду не влияет */
  errorCount: number
  /** Часовой пояс проекта (имя IANA): в нём показаны время и дни, в нём сервер отсчитывает «сегодня» */
  timezone: string
}

export interface LogQuery {
  /** Пусто — любая важность */
  severity: LogSeverity | ''
  /** Пусто — любой вид */
  kind: LogKind | ''
  period: LogPeriod
  page: number
}

function queryString({ severity, kind, period, page }: LogQuery): string {
  const params = new URLSearchParams()
  if (severity !== '') {
    params.set('severity', severity)
  }
  if (kind !== '') {
    params.set('kind', kind)
  }
  if (period !== '30d') {
    params.set('period', period)
  }
  if (page > 1) {
    params.set('page', String(page))
  }
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

/** Страница журнала; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function listLogs(projectId: string, query: LogQuery, signal?: AbortSignal): Promise<LogPage> {
  return apiRequest<LogPage>(
    `/api/admin/projects/${encodeURIComponent(projectId)}/logs${queryString(query)}`,
    signal ? { signal } : {},
  )
}
