import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { leadsCsvUrl, listLeads, setLeadHandled, type Lead, type LeadPage, type LeadState } from '../../api/leads'
import { contactTime, sourcePage, telHref } from './lead-format'
import '../../styles/leads.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: LeadPage }

/** Пауза после ввода в поиск, прежде чем спросить сервер */
const SEARCH_DELAY_MS = 300

const STATES: { value: LeadState; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'new', label: 'Новые' },
  { value: 'handled', label: 'Обработанные' },
]

function isProjectNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.code !== 'LEAD_NOT_FOUND'
}

function Muted({ text = '—' }: { text?: string }) {
  return <span className="muted">{text}</span>
}

function TelegramCell({ lead }: { lead: Lead }) {
  if (lead.tgUsername) {
    return (
      <a href={`https://t.me/${lead.tgUsername}`} target="_blank" rel="noopener noreferrer">
        @{lead.tgUsername}
      </a>
    )
  }
  return lead.tgUserId ? <Muted text="есть, без @имени" /> : <Muted />
}

function sourceText(lead: Lead): string {
  if (lead.sourceUrl) {
    return sourcePage(lead.sourceUrl)
  }
  return lead.tgUserId ? 'из Telegram' : '—'
}

interface LeadRowProps {
  lead: Lead
  projectId: string
  busy: boolean
  onToggle: (lead: Lead) => void
}

function LeadRow({ lead, projectId, busy, onToggle }: LeadRowProps) {
  const isNew = lead.handledAt === null
  const name = lead.name ?? 'Без имени'
  return (
    <tr className="row-link">
      <td>
        <span className="lead-name">
          {isNew && <span className="dot info" title="Новый лид" aria-hidden="true" />}
          <span className={lead.name ? undefined : 'muted'}>{name}</span>
        </span>
        {isNew && <div className="caption">новый</div>}
      </td>
      <td>
        {lead.phone ? (
          <a className="num lead-phone" href={telHref(lead.phone)}>
            {lead.phone}
          </a>
        ) : (
          <Muted />
        )}
      </td>
      <td>
        <TelegramCell lead={lead} />
      </td>
      <td className="hide-narrow muted">{sourceText(lead)}</td>
      <td className="hide-narrow">
        <div className="cut" title={lead.firstMessage ?? undefined}>
          {lead.firstMessage ?? <Muted />}
        </div>
      </td>
      <td className="hide-narrow muted num">{contactTime(lead.contactReceivedAt ?? lead.createdAt)}</td>
      <td>
        <label className="switch">
          <input
            type="checkbox"
            aria-label={`Обработан: ${name}`}
            checked={!isNew}
            disabled={busy}
            onChange={() => {
              onToggle(lead)
            }}
          />
          <i />
        </label>
      </td>
      <td>
        <Link to={`/projects/${projectId}/tickets/${encodeURIComponent(lead.id)}`}>Переписка</Link>
      </td>
    </tr>
  )
}

interface PagerProps {
  list: LeadPage
  onPage: (page: number) => void
}

function Pager({ list, onPage }: PagerProps) {
  const from = (list.page - 1) * list.pageSize + 1
  const to = from + list.leads.length - 1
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

function NoLeads({ projectId }: { projectId: string }) {
  return (
    <section className="card">
      <div className="empty">
        <h2>Лидов пока нет</h2>
        <p>Лид — это посетитель, с которым можно связаться: он оставил телефон или написал из Telegram.</p>
        <p>
          Откуда они берутся: в начале разговора на сайте бот просит телефон — кто оставил, появляется здесь. А кто
          написал вашему боту в Telegram, попадает сюда сразу: его имя в Telegram уже известно.
        </p>
        <Link className="btn primary" to={`/projects/${projectId}/settings/texts`}>
          Посмотреть, как бот просит телефон
        </Link>
      </div>
    </section>
  )
}

function NothingFound({ q, onReset }: { q: string; onReset: () => void }) {
  return (
    <div className="empty">
      <h2>По такому отбору ничего не нашлось</h2>
      <p>
        {q === '' ? 'Под этот отбор лидов нет.' : `Лидов по запросу «${q}» нет.`} Попробуйте другое имя или номер, либо
        посмотрите в другом отборе.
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
        Загружаем лиды…
      </p>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить лиды. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

interface LeadsTableProps {
  list: LeadPage
  projectId: string
  busy: ReadonlySet<string>
  onToggle: (lead: Lead) => void
  onPage: (page: number) => void
}

function LeadsTable({ list, projectId, busy, onToggle, onPage }: LeadsTableProps) {
  return (
    <>
      <div className="scroll-x">
        <table className="table">
          <thead>
            <tr>
              <th>Имя</th>
              <th>Телефон</th>
              <th>Telegram</th>
              <th className="hide-narrow">Страница, с которой пришёл</th>
              <th className="hide-narrow">Первое сообщение</th>
              <th className="hide-narrow">Контакт появился</th>
              <th>Обработан</th>
              <th>
                <span className="hide-narrow">Переписка</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.leads.map((lead) => (
              <LeadRow key={lead.id} lead={lead} projectId={projectId} busy={busy.has(lead.id)} onToggle={onToggle} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="caption leads-note">
        <span className="dot info" aria-hidden="true" /> Синяя точка — новый лид: с ним ещё никто не связался.
        Свяжетесь — включите «Обработан».
      </p>
      <Pager list={list} onPage={onPage} />
    </>
  )
}

/** Текст ошибки отметки «обработан» */
function toggleErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'LEAD_NOT_FOUND') {
    return 'Лид не найден: обновите страницу.'
  }
  return describeError(error)
}

/** Лиды проекта (макет docs/saas-platform/mockups/leads.html) */
export function LeadsPage() {
  const projectId = useParams().projectId ?? ''
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [leadState, setLeadState] = useState<LeadState>('all')
  const [pageNumber, setPageNumber] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState } | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [toggleError, setToggleError] = useState<string | null>(null)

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
  const requestKey = JSON.stringify([projectId, q, leadState, pageNumber, attempt])
  const state: LoadState = loaded?.key === requestKey ? loaded.state : { status: 'loading' }
  const setState = (next: LoadState) => {
    setLoaded({ key: requestKey, state: next })
  }

  useEffect(() => {
    const controller = new AbortController()
    const finish = (next: LoadState) => {
      setLoaded({ key: requestKey, state: next })
    }
    listLeads(projectId, { q, state: leadState, page: pageNumber }, controller.signal).then(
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
  }, [projectId, q, leadState, pageNumber, requestKey])

  const updateLead = (id: string, handledAt: string | null) => {
    setLoaded((current) => {
      if (current?.state.status !== 'ready') {
        return current
      }
      const { list } = current.state
      const leads = list.leads.map((lead) => (lead.id === id ? { ...lead, handledAt } : lead))
      return { key: current.key, state: { status: 'ready', list: { ...list, leads } } }
    })
  }

  const setLeadBusy = (id: string, on: boolean) => {
    setBusy((current) => {
      const next = new Set(current)
      if (on) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  }

  const toggle = (lead: Lead) => {
    setToggleError(null)
    setLeadBusy(lead.id, true)
    setLeadHandled(projectId, lead.id, lead.handledAt === null)
      .then(
        (result) => {
          updateLead(lead.id, result.handledAt)
        },
        (error: unknown) => {
          if (isProjectNotFound(error)) {
            setState({ status: 'not-found' })
            return
          }
          setToggleError(toggleErrorText(error))
        },
      )
      .finally(() => {
        setLeadBusy(lead.id, false)
      })
  }

  const filtered = q !== '' || leadState !== 'all'
  const nothingAtAll = state.status === 'ready' && state.list.total === 0 && !filtered && search.trim() === ''

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Лиды</h1>
          <p className="muted">
            Посетители, которые оставили телефон или Telegram, — им можно позвонить или написать. Кто писал в чат на
            сайте и не оставил контактов, сюда не попадает.
          </p>
        </div>
      </div>
      {state.status === 'not-found' ? (
        <div className="notice bad" role="alert">
          <span className="dot bad" aria-hidden="true" />
          <p>Проект не найден: его нет или он принадлежит другому аккаунту.</p>
        </div>
      ) : nothingAtAll ? (
        <NoLeads projectId={projectId} />
      ) : (
        <section className="card" aria-label="Список лидов">
          <div className="toolbar">
            <input
              className="input"
              type="search"
              aria-label="Поиск по лидам"
              placeholder="Имя, телефон или имя в Telegram"
              maxLength={100}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
              }}
            />
            {STATES.map((option) => (
              <button
                key={option.value}
                className="chip"
                type="button"
                aria-pressed={leadState === option.value}
                onClick={() => {
                  setLeadState(option.value)
                  setPageNumber(1)
                }}
              >
                {option.label}
              </button>
            ))}
            <a className="btn small push" href={leadsCsvUrl(projectId, { q, state: leadState })} download>
              Выгрузить в CSV
            </a>
          </div>
          {toggleError !== null && (
            <div className="notice bad leads-toggle-error" role="alert">
              <span className="dot bad" aria-hidden="true" />
              <p>Не удалось изменить отметку. {toggleError}</p>
            </div>
          )}
          {state.status !== 'ready' ? (
            <LoadProblem
              state={state}
              onRetry={() => {
                setAttempt((value) => value + 1)
              }}
            />
          ) : state.list.total === 0 ? (
            <NothingFound
              q={q}
              onReset={() => {
                setSearch('')
                setQ('')
                setLeadState('all')
                setPageNumber(1)
              }}
            />
          ) : (
            <LeadsTable list={state.list} projectId={projectId} busy={busy} onToggle={toggle} onPage={setPageNumber} />
          )}
        </section>
      )}
    </>
  )
}
