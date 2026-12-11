import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { getProject, type ProjectSummary } from '../../api/projects'
import { getSummary, type Summary, type SummaryPeriod } from '../../api/summary'
import { listTickets, type Ticket } from '../../api/tickets'
import { sourcePage } from './lead-format'
import '../../styles/summary.css'

interface SummaryData { summary: Summary; project: ProjectSummary; tickets: Ticket[] }
type LoadState =
  | { status: 'ready'; data: SummaryData }
  | { status: 'error'; message: string }
  | { status: 'not-found' }

const STATUS_TEXT = { NEW: 'Новое', IN_PROGRESS: 'В работе', WAITING_CLIENT: 'Ждём клиента', CLOSED: 'Закрыто' }
const DELIVERY_TEXT = { failed: 'Не доставлено', pending: 'Отправляется', delivered: 'Доставлено' }

function timeOf(value: string | null, timezone: string): string {
  return value === null ? '—' : new Date(value).toLocaleString('ru-RU', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' })
}

function durationOf(seconds: number | null): string {
  if (seconds === null) return '—'
  const rounded = Math.round(seconds)
  return `${String(Math.floor(rounded / 60))} мин ${String(rounded % 60)} с`
}

function comparison(current: number, previous: number): string {
  const delta = current - previous
  if (delta === 0) return 'Столько же, сколько за прошлый период'
  return `На ${String(Math.abs(delta))} ${delta > 0 ? 'больше' : 'меньше'}, чем за прошлый период`
}

function Connections({ data, base }: { data: SummaryData; base: string }) {
  const { summary, project } = data
  const status = summary.connection?.status
  const links = [
    { name: 'Сайт', value: project.domain ?? 'Домен не указан', ok: project.domain !== null },
    { name: 'Бот', value: project.connection ? `@${project.connection.botUsername}` : 'Не подключён', ok: status !== undefined && status !== 'TOKEN_REVOKED' },
    { name: 'Группа', value: status === 'GROUP_LOST' ? 'У бота нет доступа или прав' : project.connection?.hasGroup ? 'Привязана' : 'Не привязана', ok: Boolean(project.connection?.hasGroup) && status === 'ACTIVE' },
    { name: 'Виджет', value: summary.widget.lastSeenAt ? `Был на связи: ${timeOf(summary.widget.lastSeenAt, summary.timezone)}` : 'За 30 дней отметок нет', ok: summary.widget.lastSeenAt !== null },
  ]
  return (
    <section className="card" aria-label="Подключение">
      <div className="card-head"><h2>Подключение</h2><Link to={`${base}/settings/site`}>Настроить</Link></div>
      <div className="summary-connections">
        {links.map((link) => <div className="summary-connection" key={link.name}>
          <div><span className={`dot ${link.ok ? 'ok' : 'wait'}`} aria-hidden="true" /> {link.name}</div>
          <div className="summary-connection-value">{link.value}</div>
        </div>)}
      </div>
    </section>
  )
}

function BrokenConnection({ summary, base }: { summary: Summary; base: string }) {
  if (summary.connection === null || summary.connection.status === 'ACTIVE') return null
  const revoked = summary.connection.status === 'TOKEN_REVOKED'
  return <div className="notice bad" role="alert"><span className="dot bad" aria-hidden="true" /><div>
    <h2>{revoked ? 'Токен бота отозван — связь с Telegram потеряна' : 'Бот потерял доступ к группе — обращения не доходят'}</h2>
    {summary.connection.statusChangedAt && <p>Состояние изменилось: {timeOf(summary.connection.statusChangedAt, summary.timezone)}.</p>}
    <p>{revoked ? 'Получите новый токен в BotFather и подключите бота в настройках проекта.' : 'Добавьте бота в администраторы группы и включите право «Управление темами».'}</p>
    <p>Не доставлено сообщений: {summary.undelivered}.</p>
    <Link className="btn small" to={`${base}/logs`}>Открыть журнал</Link>
  </div></div>
}

function Metrics({ summary }: { summary: Summary }) {
  const tiles = [
    { label: 'Обращений', value: summary.tickets, note: comparison(summary.tickets, summary.previous.tickets) },
    { label: 'Новых лидов', value: summary.newLeads, note: comparison(summary.newLeads, summary.previous.newLeads) },
    { label: 'Открыто сейчас', value: summary.openNow, note: 'Все незакрытые обращения проекта' },
    { label: 'До первого ответа', value: durationOf(summary.avgFirstReplySeconds), note: 'в среднем, только по обращениям с ответом' },
    { label: 'Ответили без напоминания', value: summary.answeredBeforeReminderShare === null ? '—' : `${String(Math.round(summary.answeredBeforeReminderShare * 100))}%`, note: 'Старые обращения без событий считаются обращениями без напоминания.' },
    { label: 'Не доставлено', value: summary.undelivered, note: 'Сообщения с подтверждённым отказом доставки' },
  ]
  return <section className="summary-tiles" aria-label="Ключевые числа">{tiles.map((tile) =>
    <div className="tile" key={tile.label}><div className="muted">{tile.label}</div><div className="tile-val num">{tile.value}</div><p className="caption">{tile.note}</p></div>,
  )}</section>
}

function DailyChart({ days }: { days: Summary['days'] }) {
  const max = Math.max(1, ...days.map((day) => day.tickets))
  const label = `Обращения по дням: ${days.map((day) => `${day.date}: ${String(day.tickets)}`).join('; ')}`
  return <section className="card" aria-labelledby="summary-chart-h">
    <div className="card-head"><h2 id="summary-chart-h">Обращения по дням</h2></div>
    <div className="summary-chart-scroll"><svg className="summary-chart" viewBox={`0 0 ${String(Math.max(1, days.length) * 42)} 150`} role="img" aria-label={label}>
      {days.map((day, index) => <g key={day.date}>
        <title>{day.date}: {day.tickets}</title>
        <rect x={index * 42 + 5} y={115 - day.tickets / max * 90} width="28" height={day.tickets / max * 90} rx="3" />
        <text x={index * 42 + 19} y="18" textAnchor="middle">{day.tickets}</text>
        <text x={index * 42 + 19} y="138" textAnchor="middle">{day.date.slice(8)}.{day.date.slice(5, 7)}</text>
      </g>)}
    </svg></div>
  </section>
}

function RecentEvents({ summary, base }: { summary: Summary; base: string }) {
  return <section className="card" aria-labelledby="summary-events-h">
    <div className="card-head"><h2 id="summary-events-h">Последние события</h2><Link to={`${base}/logs`}>Весь журнал</Link></div>
    {summary.lastEvents.length === 0 ? <p className="muted">Событий пока нет</p> : <ul className="summary-events">
      {summary.lastEvents.map((event) => <li key={event.id}>
        <span className={`dot ${event.severity === 'ERROR' ? 'bad' : event.severity === 'WARNING' ? 'wait' : 'info'}`} aria-hidden="true" />
        <div><div>{event.message}</div><div className="caption">{timeOf(event.lastOccurredAt, summary.timezone)}{event.repeatCount > 1 ? ` · повторений: ${String(event.repeatCount)}` : ''}</div></div>
      </li>)}
    </ul>}
  </section>
}

function RecentTickets({ data, base }: { data: SummaryData; base: string }) {
  return <section className="card" aria-labelledby="summary-tickets-h">
    <div className="card-head"><h2 id="summary-tickets-h">Последние обращения</h2><Link to={`${base}/tickets`}>Все обращения</Link></div>
    {data.tickets.length === 0 ? <p>Обращений ещё не было</p> : <div className="summary-table-scroll"><table className="table">
      <thead><tr><th>Посетитель</th><th>Первое сообщение</th><th className="hide-narrow">Страница</th><th>Состояние</th><th>Доставка</th><th className="hide-narrow">Когда</th></tr></thead>
      <tbody>{data.tickets.map((ticket) => <tr key={ticket.id}>
        <td><Link to={`${base}/tickets/${encodeURIComponent(ticket.id)}`}>{ticket.name ?? (ticket.tgUsername ? `@${ticket.tgUsername}` : 'Посетитель сайта')}</Link></td>
        <td className="summary-message">{ticket.firstMessage ?? '—'}</td>
        <td className="hide-narrow muted">{ticket.sourceUrl ? sourcePage(ticket.sourceUrl) : '—'}</td>
        <td>{STATUS_TEXT[ticket.status]}</td><td>{DELIVERY_TEXT[ticket.delivery]}</td>
        <td className="hide-narrow muted num">{timeOf(ticket.createdAt, data.summary.timezone)}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>
}

/** Заголовок «всё подключено» — только при рабочей связи и привязанной группе; сломанную связь объясняет BrokenConnection. */
function EmptySummary({ data }: { data: SummaryData }) {
  const { summary, project } = data
  const ready = summary.connection?.status === 'ACTIVE' && project.connection?.hasGroup === true
  return <div className="notice info"><div>
    {ready && <h3>Всё подключено, ждём первое обращение</h3>}
    <p>Здесь появятся числа, когда посетители начнут писать. Откройте свой сайт и напишите в чат, чтобы проверить подключение.</p>
  </div></div>
}

function SummaryContent({ data, base }: { data: SummaryData; base: string }) {
  return <>
    <BrokenConnection summary={data.summary} base={base} />
    <Connections data={data} base={base} />
    {data.tickets.length === 0 && <EmptySummary data={data} />}
    {data.tickets.length > 0 && <Metrics summary={data.summary} />}
    <div className="summary-grid">{data.tickets.length > 0 && <DailyChart days={data.summary.days} />}<RecentEvents summary={data.summary} base={base} /></div>
    {data.tickets.length > 0 && <RecentTickets data={data} base={base} />}
  </>
}

/** Сводка проекта: ответы прежнего проекта или периода после перехода не показываются. */
export function SummaryPage() {
  const projectId = useParams().projectId ?? ''
  const [period, setPeriod] = useState<SummaryPeriod>('7d')
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState } | null>(null)
  const requestKey = JSON.stringify([projectId, period, attempt])
  const state = loaded?.key === requestKey ? loaded.state : null
  const base = `/projects/${encodeURIComponent(projectId)}`
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      getSummary(projectId, period, controller.signal), getProject(projectId, controller.signal),
      listTickets(projectId, { q: '', status: 'all', undeliveredOnly: false, page: 1 }, controller.signal),
    ]).then(([summary, project, page]) => {
      if (!controller.signal.aborted) setLoaded({ key: requestKey, state: { status: 'ready', data: { summary, project, tickets: page.tickets.slice(0, 5) } } })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      const next: LoadState = error instanceof ApiError && error.status === 404 ? { status: 'not-found' } : { status: 'error', message: describeError(error) }
      setLoaded({ key: requestKey, state: next })
    })
    return () => { controller.abort() }
  }, [projectId, period, requestKey])

  return <>
    <div className="page-head"><div><h1>Сводка</h1>{state?.status === 'ready' && <p className="muted">{state.data.project.name} · часовой пояс: {state.data.summary.timezone}</p>}</div>
      <div className="row" role="group" aria-label="Период">{(['7d', '30d'] as const).map((value) =>
        <button key={value} type="button" className="chip" aria-pressed={period === value} onClick={() => { setPeriod(value) }}>{value === '7d' ? '7 дней' : '30 дней'}</button>,
      )}</div>
    </div>
    {state === null ? <p role="status">Загружаем сводку…</p> : state.status === 'not-found' ?
      <div className="notice bad" role="alert">Проект не найден: его нет или он принадлежит другому аккаунту.</div> : state.status === 'error' ?
      <div className="notice bad" role="alert"><div><p>Не удалось загрузить сводку. {state.message}</p><button type="button" className="btn small" onClick={() => { setAttempt((value) => value + 1) }}>Повторить</button></div></div> :
      <SummaryContent data={state.data} base={base} />}
  </>
}
