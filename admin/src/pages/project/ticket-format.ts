import type { Delivery, Ticket, TicketStatus } from '../../api/tickets'
import { contactTime, sourcePage } from './lead-format'

/** Точка у метки: ok, bad, wait, info или пусто */
export interface Mark {
  label: string
  dot: 'ok' | 'bad' | 'wait' | 'info' | ''
}

export const STATUS_MARKS: Record<TicketStatus, Mark> = {
  NEW: { label: 'Новое', dot: 'info' },
  IN_PROGRESS: { label: 'В работе', dot: 'wait' },
  WAITING_CLIENT: { label: 'Ждём клиента', dot: '' },
  CLOSED: { label: 'Закрыто', dot: 'ok' },
}

export const DELIVERY_MARKS: Record<Delivery, Mark> = {
  delivered: { label: 'Доставлено', dot: 'ok' },
  pending: { label: 'Доставляется', dot: 'wait' },
  failed: { label: 'Не доставлено', dot: 'bad' },
}

/** «Марина · @marina_home», «@dasha_design», «Посетитель сайта» */
export function visitorName(ticket: Pick<Ticket, 'name' | 'tgUsername' | 'tgUserId'>): string {
  const parts = [ticket.name, ticket.tgUsername ? `@${ticket.tgUsername}` : null].filter(
    (part): part is string => part !== null && part !== '',
  )
  if (parts.length > 0) {
    return parts.join(' · ')
  }
  return ticket.tgUserId ? 'Без имени' : 'Посетитель сайта'
}

/** Откуда пришёл: страница сайта или «написал боту в Telegram» */
export function ticketSource(ticket: Pick<Ticket, 'sourceUrl' | 'tgUserId'>): string {
  if (ticket.sourceUrl) {
    return sourcePage(ticket.sourceUrl)
  }
  return ticket.tgUserId ? 'написал боту в Telegram' : '—'
}

/** «сегодня, 14:05» → { day: 'сегодня', clock: '14:05' } — по часам браузера */
export function dayAndClock(iso: string, now: Date = new Date()): { day: string; clock: string } {
  const text = contactTime(iso, now)
  const cut = text.lastIndexOf(', ')
  return { day: text.slice(0, cut), clock: text.slice(cut + 2) }
}

const REASON_CODES: Record<string, string> = {
  bot_not_running: 'бот проекта не запущен',
  no_support_desk: 'у проекта нет группы поддержки или бот не запущен',
  no_topic: 'у обращения нет темы в группе',
  no_channel: 'у посетителя не осталось ни одного канала связи',
  nothing_to_show: 'сообщению нечего показать',
}

const PLACES: Record<string, string> = {
  TOPIC: 'В группу',
  VISITOR: 'Посетителю',
  TELEGRAM: 'В личку посетителю',
  WEB: 'В чат на сайте',
}

/** «TOPIC: no_topic» → «В группу: у обращения нет темы в группе»; несколько причин — через «; » */
export function describeReason(deliveryError: string): string {
  return deliveryError
    .split('; ')
    .map((part) => {
      const cut = part.indexOf(': ')
      const place = PLACES[part.slice(0, cut)]
      if (cut === -1 || place === undefined) {
        return part
      }
      const reason = part.slice(cut + 2)
      return `${place}: ${REASON_CODES[reason] ?? reason}`
    })
    .join('; ')
}
