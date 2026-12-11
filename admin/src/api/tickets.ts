import { apiRequest } from './client'

export type TicketStatus = 'NEW' | 'IN_PROGRESS' | 'WAITING_CLIENT' | 'CLOSED'
export type TicketStatusFilter = TicketStatus | 'all'
/** Доставка в группу: доставлено (и старые записи без отметки), отправляется, не доставлено */
export type Delivery = 'delivered' | 'pending' | 'failed'

/** Обращение в списке; номер — он же адрес /tickets/:ticketId */
export interface Ticket {
  id: string
  /** Имя из Telegram; null — посетитель сайта без имени */
  name: string | null
  phone: string | null
  tgUserId: string | null
  tgUsername: string | null
  /** Адрес страницы сайта, откуда пришёл; null — написал боту в Telegram */
  sourceUrl: string | null
  status: TicketStatus
  firstMessage: string | null
  /** Сообщений без заметок для своих */
  messageCount: number
  delivery: Delivery
  /** ISO */
  createdAt: string
}

export interface TicketPage {
  tickets: Ticket[]
  /** Сколько всего подходит под отбор */
  total: number
  page: number
  pageSize: number
  /** Сколько сообщений проекта не доставлено — для предупреждения над списком */
  undelivered: number
}

export interface TicketQuery {
  /** Поиск по имени, имени в Telegram, телефону и словам из сообщений */
  q: string
  status: TicketStatusFilter
  undeliveredOnly: boolean
  page: number
}

export interface TicketMessage {
  id: string
  direction: 'USER_TO_SUPPORT' | 'SUPPORT_TO_USER'
  channel: 'TELEGRAM' | 'WEB'
  /** Пусто у сообщения только с вложением */
  text: string
  mediaType: 'IMAGE' | 'VOICE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'STICKER' | 'ANIMATION' | 'VIDEO_NOTE' | null
  /** Адрес вложения на сервере; null — вложения нет */
  mediaUrl: string | null
  /** Секунды, у голосовых */
  mediaDuration: number | null
  delivery: Delivery
  /** Причина отказа вида «МЕСТО: причина»; null — отказа не было */
  deliveryError: string | null
  /** Когда сообщение стало «доставляется» (ISO); null — неизвестно, у старых записей */
  deliveryStartedAt: string | null
  /** Заметка для своих: посетитель её не видел */
  isInternal: boolean
  authorName: string | null
  createdAt: string
}

export interface TicketDetail extends Ticket {
  /** Есть ли у обращения тема в группе; нет — повтор отправки невозможен */
  hasTopic: boolean
}

export interface TicketConversation {
  ticket: TicketDetail
  messages: TicketMessage[]
  /** Переписка длиннее предела: показаны только последние записи */
  truncated: boolean
}

export interface ResendResult {
  /** delivered — дошло; failed — не вышло снова, причина в message.deliveryError */
  status: 'delivered' | 'failed'
  message: TicketMessage
}

function projectPath(projectId: string): string {
  return `/api/admin/projects/${encodeURIComponent(projectId)}`
}

function queryString({ q, status, undeliveredOnly, page }: TicketQuery): string {
  const params = new URLSearchParams()
  if (q !== '') {
    params.set('q', q)
  }
  if (status !== 'all') {
    params.set('status', status)
  }
  if (undeliveredOnly) {
    params.set('undelivered', '1')
  }
  if (page > 1) {
    params.set('page', String(page))
  }
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

/** Страница обращений; чужой или несуществующий проект — ApiError 404 PROJECT_NOT_FOUND */
export function listTickets(projectId: string, query: TicketQuery, signal?: AbortSignal): Promise<TicketPage> {
  return apiRequest<TicketPage>(
    `${projectPath(projectId)}/tickets${queryString(query)}`,
    signal ? { signal } : {},
  )
}

/** Обращение с перепиской; нет такого в проекте — ApiError 404 TICKET_NOT_FOUND */
export function getTicket(projectId: string, ticketId: string, signal?: AbortSignal): Promise<TicketConversation> {
  return apiRequest<TicketConversation>(
    `${projectPath(projectId)}/tickets/${encodeURIComponent(ticketId)}`,
    signal ? { signal } : {},
  )
}

/**
 * Отправить снова недоставленное сообщение. Ошибки: 404 MESSAGE_NOT_FOUND; 409
 * MESSAGE_NOT_FAILED — уже не «не доставлено»; 409 MESSAGE_NOT_RESTORABLE — по записи не повторить.
 */
export function resendMessage(projectId: string, messageId: string): Promise<ResendResult> {
  return apiRequest<ResendResult>(
    `${projectPath(projectId)}/messages/${encodeURIComponent(messageId)}/resend`,
    { method: 'POST' },
  )
}
