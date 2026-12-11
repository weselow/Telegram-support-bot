import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { getTicket, resendMessage, type TicketConversation, type TicketMessage } from '../../api/tickets'
import { contactTime, telHref } from './lead-format'
import { dayAndClock, describeReason, STATUS_MARKS, ticketSource, visitorName } from './ticket-format'
import '../../styles/tickets.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found'; what: 'project' | 'ticket' }
  | { status: 'error'; message: string }
  | { status: 'ready'; conversation: TicketConversation }

const MEDIA_LABELS: Record<NonNullable<TicketMessage['mediaType']>, string> = {
  IMAGE: 'Картинка',
  VOICE: 'Голосовое сообщение',
  VIDEO: 'Видео',
  AUDIO: 'Аудио',
  DOCUMENT: 'Документ',
  STICKER: 'Стикер',
  ANIMATION: 'Анимация',
  VIDEO_NOTE: 'Видеосообщение',
}

function notFoundOf(error: unknown): 'project' | 'ticket' | null {
  if (!(error instanceof ApiError) || error.status !== 404) {
    return null
  }
  return error.code === 'TICKET_NOT_FOUND' ? 'ticket' : 'project'
}

function duration(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`
}

function Attachment({ message }: { message: TicketMessage }) {
  if (message.mediaUrl === null || message.mediaType === null) {
    return null
  }
  const label = MEDIA_LABELS[message.mediaType]
  if (message.mediaType === 'IMAGE') {
    return <img className="attach" src={message.mediaUrl} alt={`Вложение: ${label.toLowerCase()}`} loading="lazy" />
  }
  const length = message.mediaDuration === null ? '' : `, ${duration(message.mediaDuration)}`
  return (
    <p>
      <a className="voice" href={message.mediaUrl} target="_blank" rel="noopener noreferrer">
        {label}
        {length}
      </a>
    </p>
  )
}

/** Сколько длится доставка: «меньше минуты», «5 мин», «2 ч 10 мин»; null — начало неизвестно */
function pendingFor(startedAt: string | null, now: number = Date.now()): string | null {
  if (startedAt === null) {
    return null
  }
  const minutes = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 60000))
  if (minutes < 1) {
    return 'меньше минуты'
  }
  if (minutes < 60) {
    return `${String(minutes)} мин`
  }
  const rest = minutes % 60
  return rest === 0 ? `${String(Math.floor(minutes / 60))} ч` : `${String(Math.floor(minutes / 60))} ч ${String(rest)} мин`
}

/** Подпись состояния доставки у сообщения */
function deliveryText(message: TicketMessage): string {
  const toVisitor = message.direction === 'SUPPORT_TO_USER'
  if (message.isInternal) {
    return 'осталась только в группе'
  }
  if (message.delivery === 'failed') {
    return toVisitor ? 'не доставлено посетителю' : 'не доставлено в группу'
  }
  if (message.delivery === 'pending') {
    const length = pendingFor(message.deliveryStartedAt)
    return length === null ? 'отправляется' : `отправляется уже ${length}`
  }
  return toVisitor ? 'у посетителя' : 'в группе'
}

function Bubble({ message }: { message: TicketMessage }) {
  const staff = message.direction === 'SUPPORT_TO_USER'
  const className = message.isInternal ? 'bubble inner' : staff ? 'bubble staff' : 'bubble'
  const author = message.authorName ?? 'Сотрудник'
  const dot = message.delivery === 'failed' ? 'bad' : message.delivery === 'pending' ? 'wait' : 'ok'
  return (
    <div className={className}>
      {message.isInternal && <div className="who">{author} · заметка для своих — посетитель не видел</div>}
      {!message.isInternal && staff && <div className="who">{author} · сотрудник</div>}
      <Attachment message={message} />
      {message.text !== '' && <p>{message.text}</p>}
      <div className="bubble-meta">
        <span className="num">{dayAndClock(message.createdAt).clock}</span>
        {!message.isInternal && (
          <span className={message.delivery === 'failed' ? 'state failed' : 'state'}>
            <span className={`dot ${dot}`} aria-hidden="true" />
            {deliveryText(message)}
          </span>
        )}
        {message.isInternal && <span>{deliveryText(message)}</span>}
      </div>
    </div>
  )
}

interface FailedProps {
  message: TicketMessage
  busy: boolean
  error: string | undefined
  onResend: (message: TicketMessage) => void
  projectId: string
}

function FailedNotice({ message, busy, error, onResend, projectId }: FailedProps) {
  const toVisitor = message.direction === 'SUPPORT_TO_USER'
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div>
        <h3>{toVisitor ? 'Этот ответ не дошёл до посетителя' : 'Это сообщение не дошло до группы'}</h3>
        <p>Сообщение сохранено и не потеряется.</p>
        {message.deliveryError !== null && <p className="muted">Причина: {describeReason(message.deliveryError)}</p>}
        {error !== undefined && <p>{error}</p>}
        <div className="row">
          <button
            className="btn primary small"
            type="button"
            disabled={busy}
            onClick={() => {
              onResend(message)
            }}
          >
            {toVisitor ? 'Отправить посетителю снова' : 'Отправить в группу снова'}
          </button>
          <Link className="btn quiet small" to={`/projects/${projectId}/logs`}>
            Открыть журнал
          </Link>
        </div>
      </div>
    </div>
  )
}

interface ChatProps {
  messages: TicketMessage[]
  projectId: string
  busy: ReadonlySet<string>
  errors: ReadonlyMap<string, string>
  onResend: (message: TicketMessage) => void
}

function Chat({ messages, projectId, busy, errors, onResend }: ChatProps) {
  const days = messages.map((message) => dayAndClock(message.createdAt).day)
  return (
    <div className="chat">
      {messages.map((message, index) => {
        const day = days[index] ?? ''
        const showDay = day !== days[index - 1]
        return (
          <div key={message.id} className="chat-item stack">
            {showDay && <div className="chat-day">{day}</div>}
            <Bubble message={message} />
            {message.delivery === 'failed' && !message.isInternal && (
              <FailedNotice
                message={message}
                busy={busy.has(message.id)}
                error={errors.get(message.id)}
                onResend={onResend}
                projectId={projectId}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function deliverySummary(messages: TicketMessage[]): { label: string; dot: string } {
  const failed = messages.filter((message) => !message.isInternal && message.delivery === 'failed').length
  if (failed > 0) {
    return { label: failed === 1 ? '1 сообщение не доставлено' : `Не доставлено сообщений: ${String(failed)}`, dot: 'bad' }
  }
  if (messages.some((message) => !message.isInternal && message.delivery === 'pending')) {
    return { label: 'Что-то ещё отправляется', dot: 'wait' }
  }
  return { label: 'Всё доставлено в группу', dot: 'ok' }
}

function Props({ conversation }: { conversation: TicketConversation }) {
  const { ticket, messages } = conversation
  const notes = messages.filter((message) => message.isInternal).length
  const count = messages.length - notes
  return (
    <section className="card" aria-labelledby="props-h">
      <div className="card-head">
        <h2 id="props-h">О посетителе</h2>
      </div>
      <dl className="props">
        <dt>Откуда пришёл</dt>
        <dd>{ticketSource(ticket)}</dd>
        <dt>Канал</dt>
        <dd>{ticket.tgUserId ? 'Telegram' : 'Чат на сайте'}</dd>
        <dt>Телефон</dt>
        <dd>
          {ticket.phone ? (
            <a className="num" href={telHref(ticket.phone)}>
              {ticket.phone}
            </a>
          ) : (
            <span className="muted">не указан</span>
          )}
        </dd>
        <dt>Telegram</dt>
        <dd>
          {ticket.tgUsername ? (
            <a href={`https://t.me/${ticket.tgUsername}`} target="_blank" rel="noopener noreferrer">
              @{ticket.tgUsername}
            </a>
          ) : (
            <span className="muted">{ticket.tgUserId ? 'есть, без @имени' : 'не указан'}</span>
          )}
        </dd>
        <dt>Первое обращение</dt>
        <dd>{contactTime(ticket.createdAt)}</dd>
        <dt>Всего сообщений</dt>
        <dd>{notes > 0 ? `${String(count)} и ${String(notes)} в заметках для своих` : String(count)}</dd>
        <dt>Тема в группе</dt>
        <dd>{ticket.hasTopic ? 'есть' : <span className="muted">нет</span>}</dd>
      </dl>
    </section>
  )
}

function Problem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем переписку…
      </p>
    )
  }
  if (state.status === 'not-found') {
    return (
      <div className="notice bad" role="alert">
        <span className="dot bad" aria-hidden="true" />
        <p>
          {state.what === 'ticket'
            ? 'Обращение не найдено: его нет в этом проекте.'
            : 'Проект не найден: его нет или он принадлежит другому аккаунту.'}
        </p>
      </div>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить переписку. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Текст ошибки повторной отправки */
function resendErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'MESSAGE_NOT_FAILED') {
    return 'Сообщение уже не числится недоставленным: обновите страницу.'
  }
  if (error instanceof ApiError && error.code === 'MESSAGE_NOT_RESTORABLE') {
    return 'Это сообщение нельзя отправить снова: в записи не осталось содержимого.'
  }
  return describeError(error)
}

/** Переписка с посетителем (макет docs/saas-platform/mockups/ticket.html) */
export function TicketPage() {
  const params = useParams()
  const projectId = params.projectId ?? ''
  const ticketId = params.ticketId ?? ''
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState } | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())

  const requestKey = JSON.stringify([projectId, ticketId, attempt])
  const state: LoadState = loaded?.key === requestKey ? loaded.state : { status: 'loading' }

  useEffect(() => {
    const controller = new AbortController()
    const finish = (next: LoadState) => {
      setLoaded({ key: requestKey, state: next })
    }
    getTicket(projectId, ticketId, controller.signal).then(
      (conversation) => {
        finish({ status: 'ready', conversation })
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        const what = notFoundOf(error)
        finish(what ? { status: 'not-found', what } : { status: 'error', message: describeError(error) })
      },
    )
    return () => {
      controller.abort()
    }
  }, [projectId, ticketId, requestKey])

  const replaceMessage = (next: TicketMessage) => {
    setLoaded((current) => {
      if (current?.state.status !== 'ready') {
        return current
      }
      const { conversation } = current.state
      const messages = conversation.messages.map((message) => (message.id === next.id ? next : message))
      return { key: current.key, state: { status: 'ready', conversation: { ...conversation, messages } } }
    })
  }

  const setMark = (id: string, on: boolean, text?: string) => {
    setBusy((current) => {
      const set = new Set(current)
      if (on) {
        set.add(id)
      } else {
        set.delete(id)
      }
      return set
    })
    setErrors((current) => {
      const map = new Map(current)
      if (text === undefined) {
        map.delete(id)
      } else {
        map.set(id, text)
      }
      return map
    })
  }

  const resend = (message: TicketMessage) => {
    setMark(message.id, true)
    resendMessage(projectId, message.id).then(
      (result) => {
        replaceMessage(result.message)
        setMark(message.id, false)
      },
      (error: unknown) => {
        setMark(message.id, false, resendErrorText(error))
      },
    )
  }

  const conversation = state.status === 'ready' ? state.conversation : null
  const summary = conversation ? deliverySummary(conversation.messages) : null

  return (
    <>
      <div>
        <p className="ticket-back">
          <Link to={`/projects/${projectId}/tickets`}>← Все обращения</Link>
        </p>
        <div className="page-head">
          <h1>
            {conversation ? visitorName(conversation.ticket) : 'Обращение'}
            {conversation?.ticket.phone && <span className="num"> · {conversation.ticket.phone}</span>}
          </h1>
          {conversation && summary && (
            <div className="row">
              <span className="tag">
                <span className={STATUS_MARKS[conversation.ticket.status].dot === '' ? 'dot' : `dot ${STATUS_MARKS[conversation.ticket.status].dot}`} aria-hidden="true" />
                {STATUS_MARKS[conversation.ticket.status].label}
              </span>
              <span className="tag">
                <span className={`dot ${summary.dot}`} aria-hidden="true" />
                {summary.label}
              </span>
            </div>
          )}
        </div>
      </div>
      {conversation === null ? (
        <Problem
          state={state}
          onRetry={() => {
            setAttempt((value) => value + 1)
          }}
        />
      ) : (
        <div className="grid-2">
          <section className="card" aria-labelledby="chat-h">
            <div className="card-head">
              <h2 id="chat-h">Переписка</h2>
              <span className="caption">время по часам вашего браузера</span>
            </div>
            {conversation.truncated && (
              <p className="caption">Переписка длинная: показаны только последние записи.</p>
            )}
            {conversation.messages.length === 0 ? (
              <p className="muted">В этом обращении пока нет сообщений.</p>
            ) : (
              <Chat messages={conversation.messages} projectId={projectId} busy={busy} errors={errors} onResend={resend} />
            )}
          </section>
          <Props conversation={conversation} />
        </div>
      )}
    </>
  )
}
