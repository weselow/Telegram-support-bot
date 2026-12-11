import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { listTickets, type Ticket, type TicketPage as TicketPageData, type TicketStatusFilter } from '../../api/tickets'
import { contactTime } from './lead-format'
import { DELIVERY_MARKS, STATUS_MARKS, ticketSource, visitorName } from './ticket-format'
import '../../styles/leads.css'
import '../../styles/tickets.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: TicketPageData }

/** Пауза после ввода в поиск, прежде чем спросить сервер */
const SEARCH_DELAY_MS = 300

const STATUSES: { value: TicketStatusFilter; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'NEW', label: 'Новые' },
  { value: 'IN_PROGRESS', label: 'В работе' },
  { value: 'WAITING_CLIENT', label: 'Ждём клиента' },
  { value: 'CLOSED', label: 'Закрытые' },
]

function isProjectNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function Tag({ label, dot }: { label: string; dot: string }) {
  return (
    <span className="tag">
      <span className={dot === '' ? 'dot' : `dot ${dot}`} aria-hidden="true" />
      {label}
    </span>
  )
}

function TicketRow({ ticket, projectId }: { ticket: Ticket; projectId: string }) {
  const status = STATUS_MARKS[ticket.status]
  const delivery = DELIVERY_MARKS[ticket.delivery]
  return (
    <tr className="row-link">
      <td>
        <Link to={`/projects/${projectId}/tickets/${encodeURIComponent(ticket.id)}`}>{visitorName(ticket)}</Link>
        {ticket.phone && <div className="caption num">{ticket.phone}</div>}
      </td>
      <td>
        <div className="cut" title={ticket.firstMessage ?? undefined}>
          {ticket.firstMessage ?? <span className="muted">—</span>}
        </div>
      </td>
      <td className="hide-narrow muted">{ticketSource(ticket)}</td>
      <td>
        <Tag {...status} />
      </td>
      <td>
        <Tag {...delivery} />
      </td>
      <td className="hide-narrow muted num">{ticket.messageCount}</td>
      <td className="hide-narrow muted num">{contactTime(ticket.createdAt)}</td>
    </tr>
  )
}

function Pager({ list, onPage }: { list: TicketPageData; onPage: (page: number) => void }) {
  const from = (list.page - 1) * list.pageSize + 1
  const to = from + list.tickets.length - 1
  const last = list.page * list.pageSize >= list.total
  return (
    <div className="pager">
      <span className="muted num">
        {from}–{to} из {list.total}
      </span>
      <div className="row">
        <button className="btn small" type="button" disabled={list.page === 1} onClick={() => { onPage(list.page - 1) }}>
          ← Назад
        </button>
        <button className="btn small" type="button" disabled={last} onClick={() => { onPage(list.page + 1) }}>
          Дальше →
        </button>
      </div>
    </div>
  )
}

function TicketsTable({ list, projectId, onPage }: { list: TicketPageData; projectId: string; onPage: (page: number) => void }) {
  return (
    <>
      <div className="scroll-x">
        <table className="table">
          <thead>
            <tr>
              <th>Посетитель</th>
              <th>Первое сообщение</th>
              <th className="hide-narrow">Страница сайта</th>
              <th>Состояние</th>
              <th>Доставка в группу</th>
              <th className="hide-narrow">Сообщений</th>
              <th className="hide-narrow">Когда</th>
            </tr>
          </thead>
          <tbody>
            {list.tickets.map((ticket) => (
              <TicketRow key={ticket.id} ticket={ticket} projectId={projectId} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="caption tickets-note">
        Доставка в группу: <Tag {...DELIVERY_MARKS.delivered} /> — сотрудники видят сообщение;{' '}
        <Tag {...DELIVERY_MARKS.pending} /> — отправляем прямо сейчас; <Tag {...DELIVERY_MARKS.failed} /> —
        сообщение сохранено, но в группу не попало.
      </p>
      <Pager list={list} onPage={onPage} />
    </>
  )
}

function NoTickets() {
  return (
    <section className="card">
      <div className="empty">
        <h2>Обращений ещё не было</h2>
        <p>Как только посетитель напишет в чат на сайте или вашему боту в Telegram, разговор появится здесь.</p>
        <p>Хотите проверить сами? Откройте свой сайт, нажмите на кнопку чата и напишите пару слов. Сообщение должно прийти в группу поддержки за пару секунд и появиться в этом списке.</p>
      </div>
    </section>
  )
}

function NothingFound({ q, onReset }: { q: string; onReset: () => void }) {
  return (
    <div className="empty">
      <h2>По такому отбору ничего не нашлось</h2>
      <p>
        {q === '' ? 'Под этот отбор обращений нет.' : `Обращений со словами «${q}» нет.`} Попробуйте другие слова
        или уберите отбор по состоянию.
      </p>
      <button className="btn primary" type="button" onClick={onReset}>
        Сбросить отбор
      </button>
    </div>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем обращения…
      </p>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить обращения. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

function UndeliveredNotice({ count, projectId, onShow }: { count: number; projectId: string; onShow: () => void }) {
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div>
        <h3>Не дошло до группы сообщений: {count}</h3>
        <p>
          Сотрудники их не видят, а посетители ждут ответа. Сами сообщения сохранены. Откройте обращение и
          отправьте сообщение в группу снова.
        </p>
        <div className="row tickets-notice-actions">
          <button className="btn primary small" type="button" onClick={onShow}>
            Показать недоставленные
          </button>
          <Link className="btn quiet small" to={`/projects/${projectId}/logs`}>
            Открыть журнал
          </Link>
        </div>
      </div>
    </div>
  )
}

/** Обращения проекта (макет docs/saas-platform/mockups/tickets.html) */
export function TicketsPage() {
  const projectId = useParams().projectId ?? ''
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<TicketStatusFilter>('all')
  const [undeliveredOnly, setUndeliveredOnly] = useState(false)
  const [pageNumber, setPageNumber] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState } | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim())
      setPageNumber(1)
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [search])

  // Ответ относится к запросу со своим ключом; ключ сменился — снова «загрузка»
  const requestKey = JSON.stringify([projectId, q, status, undeliveredOnly, pageNumber, attempt])
  const state: LoadState = loaded?.key === requestKey ? loaded.state : { status: 'loading' }

  useEffect(() => {
    const controller = new AbortController()
    const finish = (next: LoadState) => {
      setLoaded({ key: requestKey, state: next })
    }
    listTickets(projectId, { q, status, undeliveredOnly, page: pageNumber }, controller.signal).then(
      (list) => {
        finish({ status: 'ready', list })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          finish(isProjectNotFound(error) ? { status: 'not-found' } : { status: 'error', message: describeError(error) })
        }
      },
    )
    return () => {
      controller.abort()
    }
  }, [projectId, q, status, undeliveredOnly, pageNumber, requestKey])

  const filtered = q !== '' || status !== 'all' || undeliveredOnly
  const nothingAtAll = state.status === 'ready' && state.list.total === 0 && !filtered && search.trim() === ''
  const resetFilter = () => {
    setSearch('')
    setQ('')
    setStatus('all')
    setUndeliveredOnly(false)
    setPageNumber(1)
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Обращения</h1>
          <p className="muted">
            Все разговоры с посетителями и отметка, дошло ли каждое обращение до группы в Telegram. Свежие сверху.
          </p>
        </div>
      </div>
      {state.status === 'not-found' ? (
        <div className="notice bad" role="alert">
          <span className="dot bad" aria-hidden="true" />
          <p>Проект не найден: его нет или он принадлежит другому аккаунту.</p>
        </div>
      ) : nothingAtAll ? (
        <NoTickets />
      ) : (
        <>
          {state.status === 'ready' && state.list.undelivered > 0 && !undeliveredOnly && (
            <UndeliveredNotice
              count={state.list.undelivered}
              projectId={projectId}
              onShow={() => {
                setUndeliveredOnly(true)
                setPageNumber(1)
              }}
            />
          )}
          <section className="card" aria-label="Список обращений">
            <div className="toolbar">
              <input
                className="input"
                type="search"
                aria-label="Поиск по обращениям"
                placeholder="Имя, телефон или слова из сообщения"
                maxLength={100}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                }}
              />
              {STATUSES.map((option) => (
                <button
                  key={option.value}
                  className="chip"
                  type="button"
                  aria-pressed={status === option.value}
                  onClick={() => {
                    setStatus(option.value)
                    setPageNumber(1)
                  }}
                >
                  {option.label}
                </button>
              ))}
              <button
                className="chip"
                type="button"
                aria-pressed={undeliveredOnly}
                onClick={() => {
                  setUndeliveredOnly(!undeliveredOnly)
                  setPageNumber(1)
                }}
              >
                Только недоставленные
              </button>
            </div>
            {state.status !== 'ready' ? (
              <LoadProblem
                state={state}
                onRetry={() => {
                  setAttempt((value) => value + 1)
                }}
              />
            ) : state.list.total === 0 ? (
              <NothingFound q={q} onReset={resetFilter} />
            ) : (
              <TicketsTable list={state.list} projectId={projectId} onPage={setPageNumber} />
            )}
          </section>
        </>
      )}
    </>
  )
}
