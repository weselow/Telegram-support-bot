import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import {
  listLogs,
  type LogItem,
  type LogKind,
  type LogPage as LogPageData,
  type LogPeriod,
  type LogSeverity,
} from '../../api/logs'
import {
  ERROR_HINTS,
  KIND_LABELS,
  PERIODS,
  ROW_NOTES,
  SEVERITY_CHIPS,
  SEVERITY_MARKS,
  errorsCaption,
  groupByDay,
  isKind,
  isPeriod,
  noErrorsTitle,
  repeatsText,
  zoneLabel,
  type DayGroup,
  type LogLink,
} from './log-format'
import '../../styles/leads.css'
import '../../styles/logs.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: LogPageData }

const ABOUT =
  'Что происходило с вашим ботом, группой и чатом на сайте. Здесь видно, если что-то сломалось, — и что с этим делать.'

function isProjectNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function ScreenLink({ projectId, link }: { projectId: string; link: LogLink }) {
  return <Link to={`/projects/${projectId}/${link.path}`}>{link.label}</Link>
}

/** Запись журнала: время, важность, вид, повторы, куда идти; у ошибки — раскрывающееся пояснение */
function LogEntry({ item, clock, projectId }: { item: LogItem; clock: string; projectId: string }) {
  const severity = SEVERITY_MARKS[item.severity]
  const parts = [severity.label, KIND_LABELS[item.kind]]
  const repeats = repeatsText(item.repeatCount)
  if (repeats !== '') {
    parts.push(repeats)
  }
  const hint = ERROR_HINTS[item.code]
  const note = ROW_NOTES[item.code]
  return (
    <li>
      <span className="log-time num">{clock}</span>
      <span className={`dot ${severity.dot}`} aria-hidden="true" />
      <div>
        <div>{item.message}</div>
        <div className="caption">
          {parts.join(' · ')}
          {item.userId !== null && (
            <>
              {' · '}
              <Link to={`/projects/${projectId}/tickets/${encodeURIComponent(item.userId)}`}>открыть обращение</Link>
            </>
          )}
          {note !== undefined && (
            <>
              {' · '}
              {note.path === undefined ? (
                note.text
              ) : (
                <ScreenLink projectId={projectId} link={{ label: note.text, path: note.path }} />
              )}
            </>
          )}
        </div>
        {hint !== undefined && (
          <details>
            <summary>Почему это важно и что сделать</summary>
            <p>
              <strong className="medium">Почему это важно:</strong> {hint.why}
            </p>
            <p>
              <strong className="medium">Что сделать:</strong> {hint.todo}{' '}
              <ScreenLink projectId={projectId} link={hint.screen} />.
            </p>
          </details>
        )}
      </div>
    </li>
  )
}

function DayBlock({ day, projectId }: { day: DayGroup; projectId: string }) {
  return (
    <div className="log-day">
      <h3>{day.title}</h3>
      <ul className="list">
        {day.items.map((entry) => (
          <LogEntry key={entry.item.id} item={entry.item} clock={entry.clock} projectId={projectId} />
        ))}
      </ul>
    </div>
  )
}

function Pager({ list, onPage }: { list: LogPageData; onPage: (page: number) => void }) {
  const from = (list.page - 1) * list.pageSize + 1
  const to = from + list.items.length - 1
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

function EmptyLog({ projectId }: { projectId: string }) {
  return (
    <section className="card">
      <div className="empty">
        <h2>В журнале пока пусто</h2>
        <p>Сюда попадает всё важное о проекте: подключили бота, привязали группу, изменили настройки, пришло первое сообщение.</p>
        <p>Если что-то сломается — например, бот потеряет права в группе, — запись появится здесь вместе с подсказкой, что сделать.</p>
        <Link className="btn primary" to={`/projects/${projectId}/summary`}>
          На сводку
        </Link>
      </div>
    </section>
  )
}

function NoErrors({ period, withEvents }: { period: LogPeriod; withEvents: boolean }) {
  return (
    <div className="notice ok" role="status">
      <span className="dot ok" aria-hidden="true" />
      <div>
        <h3>{noErrorsTitle(period)}</h3>
        <p>
          Бот на связи, группа привязана, все сообщения посетителей дошли до сотрудников.
          {withEvents && ' Ниже — обычные события проекта.'}
        </p>
      </div>
    </div>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем журнал…
      </p>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить журнал. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

function NothingFound({ onReset }: { onReset: () => void }) {
  return (
    <div className="empty">
      <h2>По такому отбору ничего не нашлось</h2>
      <p>Под этот отбор записей нет. Попробуйте другую важность, вид или период.</p>
      <button className="btn primary" type="button" onClick={onReset}>
        Сбросить отбор
      </button>
    </div>
  )
}

/** Журнал проекта (макет docs/saas-platform/mockups/logs.html) */
export function LogsPage() {
  const projectId = useParams().projectId ?? ''
  const [severity, setSeverity] = useState<LogSeverity | ''>('')
  const [kind, setKind] = useState<LogKind | ''>('')
  const [period, setPeriod] = useState<LogPeriod>('30d')
  const [pageNumber, setPageNumber] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState } | null>(null)

  // Ответ относится к запросу со своим ключом; ключ сменился — снова «загрузка»
  const requestKey = JSON.stringify([projectId, severity, kind, period, pageNumber, attempt])
  const state: LoadState = loaded?.key === requestKey ? loaded.state : { status: 'loading' }

  useEffect(() => {
    const controller = new AbortController()
    const finish = (next: LoadState) => {
      setLoaded({ key: requestKey, state: next })
    }
    listLogs(projectId, { severity, kind, period, page: pageNumber }, controller.signal).then(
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
  }, [projectId, severity, kind, period, pageNumber, requestKey])

  const list = state.status === 'ready' ? state.list : null
  const filtered = severity !== '' || kind !== '' || period !== '30d'
  // Журнал пуст целиком: без отбора за 30 суток (дольше записи не хранятся) записей нет
  const emptyJournal = list !== null && !filtered && list.total === 0
  const onlyErrors = severity === 'ERROR'
  const days = list === null ? [] : groupByDay(list.items, list.timezone)
  const timeNote = list === null ? '' : ` Время — ${zoneLabel(list.timezone)}.`

  const resetFilter = () => {
    setSeverity('')
    setKind('')
    setPeriod('30d')
    setPageNumber(1)
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Журнал</h1>
          <p className="muted">
            {ABOUT}
            {timeNote}
          </p>
        </div>
      </div>
      {state.status === 'not-found' ? (
        <div className="notice bad" role="alert">
          <span className="dot bad" aria-hidden="true" />
          <p>Проект не найден: его нет или он принадлежит другому аккаунту.</p>
        </div>
      ) : emptyJournal ? (
        <EmptyLog projectId={projectId} />
      ) : (
        <>
          {list !== null && list.errorCount === 0 && <NoErrors period={period} withEvents={!onlyErrors} />}
          <section className="card" aria-label="Записи журнала">
            <div className="toolbar">
              {SEVERITY_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  className="chip"
                  type="button"
                  aria-pressed={severity === chip.value}
                  onClick={() => {
                    setSeverity(chip.value)
                    setPageNumber(1)
                  }}
                >
                  {chip.label}
                </button>
              ))}
              <select
                className="input logs-select"
                aria-label="Вид записи"
                value={kind}
                onChange={(event) => {
                  const value: string = event.target.value
                  setKind(value === '' || isKind(value) ? value : '')
                  setPageNumber(1)
                }}
              >
                <option value="">Все виды</option>
                {Object.entries(KIND_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <span className="caption push">Храним 30 дней</span>
              <select
                className="input logs-select"
                aria-label="Период"
                value={period}
                onChange={(event) => {
                  const value: string = event.target.value
                  if (isPeriod(value)) {
                    setPeriod(value)
                  }
                  setPageNumber(1)
                }}
              >
                {PERIODS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            {onlyErrors && list !== null && list.errorCount > 0 && (
              <p className="caption logs-caption">{errorsCaption(list.errorCount, period)}</p>
            )}
            {state.status !== 'ready' ? (
              <LoadProblem
                state={state}
                onRetry={() => {
                  setAttempt((value) => value + 1)
                }}
              />
            ) : list !== null && list.total === 0 ? (
              <NothingFound onReset={resetFilter} />
            ) : (
              days.map((day) => <DayBlock key={day.title} day={day} projectId={projectId} />)
            )}
            {list !== null && list.total > 0 && <Pager list={list} onPage={setPageNumber} />}
          </section>
        </>
      )}
    </>
  )
}
