import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react'
import { useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { getTiming, resetTiming, saveTiming, type SeniorCandidate, type TimingView } from '../../api/timing'
import {
  draftOf,
  hasErrors,
  hasOrderError,
  inHours,
  isSameDraft,
  nowIn,
  seniorLabel,
  settingsOf,
  shortTime,
  TIMEZONES,
  validateTiming,
  type TimingDraft,
  type TimingErrors,
} from './timing-form'
import '../../styles/timing-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: TimingView }

type SaveState = { status: 'idle' | 'saving' | 'saved' | 'reset' } | { status: 'error'; message: string }

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

const SAVE_REFUSALS: Record<string, string> = {
  TIMING_ORDER: 'Сроки должны идти по порядку: первое напоминание, второе, потом сообщение старшему.',
  UNKNOWN_SENIOR: 'Старшим можно выбрать только вас или администратора группы поддержки. Обновите страницу.',
  INVALID_TIMING_SETTINGS: 'Сервер не принял сроки: проверьте поля и попробуйте ещё раз.',
}

function saveErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 400) {
    return SAVE_REFUSALS[error.code] ?? SAVE_REFUSALS.INVALID_TIMING_SETTINGS ?? ''
  }
  return describeError(error)
}

function SaveNotice({ save }: { save: SaveState }) {
  if (save.status === 'saved' || save.status === 'reset') {
    return (
      <div className="notice ok" role="status">
        <span className="dot ok" aria-hidden="true" />
        <div>
          <h3>{save.status === 'reset' ? 'Вернули значения по умолчанию' : 'Сохранено'}</h3>
          <p>
            Новые сроки действуют для обращений, которые придут с этой минуты. Для уже открытых напоминания придут по
            прежним срокам.
          </p>
        </div>
      </div>
    )
  }
  if (save.status === 'error') {
    return (
      <div className="notice bad" role="alert">
        <span className="dot bad" aria-hidden="true" />
        <p>Не удалось сохранить. {save.message}</p>
      </div>
    )
  }
  return null
}

interface NumberFieldProps {
  id: string
  label: string
  unit: string
  value: string
  hint: string
  errors: string[] | undefined
  extra?: ReactNode
  onChange: (value: string) => void
}

function NumberField({ id, label, unit, value, hint, errors, extra, onChange }: NumberFieldProps) {
  const errorId = `${id}-err`
  const hintId = `${id}-hint`
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="with-unit">
        <input
          className={errors ? 'input num bad' : 'input num'}
          id={id}
          type="number"
          min="1"
          inputMode="numeric"
          value={value}
          aria-invalid={errors ? 'true' : undefined}
          aria-describedby={errors ? `${errorId} ${hintId}` : hintId}
          onChange={(event) => {
            onChange(event.target.value)
          }}
        />
        <span>{unit}</span>
        {extra}
      </div>
      {errors && (
        <div className="field-error" id={errorId} role="alert">
          {errors.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <span className="hint" id={hintId}>
        {hint}
      </span>
    </div>
  )
}

function Readiness({ senior }: { senior: SeniorCandidate | undefined }) {
  if (!senior) {
    return null
  }
  if (senior.canMessage === true) {
    return (
      <p className="readiness">
        <span className="dot ok" aria-hidden="true" /> Бот может написать этому человеку.
      </p>
    )
  }
  if (senior.canMessage === false) {
    return (
      <p className="readiness bad">
        <span className="dot bad" aria-hidden="true" /> Этот человек ещё не нажал «Старт» у бота: личное сообщение не
        дойдёт, бот напишет остальным администраторам группы.
      </p>
    )
  }
  return (
    <p className="readiness">
      <span className="dot wait" aria-hidden="true" /> Не удалось проверить, может ли бот написать этому человеку: бот
      проекта не запущен или Telegram не ответил.
    </p>
  )
}

interface SeniorFieldProps {
  view: TimingView
  value: string
  onChange: (value: string) => void
}

function SeniorField({ view, value, onChange }: SeniorFieldProps) {
  const bot = view.botUsername ? `@${view.botUsername}` : 'бота проекта'
  if (view.seniors.length === 0) {
    return (
      <div className="field">
        <span className="field-label">Кто старший</span>
        <p className="hint">
          Выбрать пока не из кого: бот не видит группу поддержки. Пока так, бот напишет всем администраторам группы.
        </p>
      </div>
    )
  }
  return (
    <div className="field">
      <label htmlFor="senior">Кто старший</label>
      <select
        className="input"
        id="senior"
        value={value}
        aria-describedby="senior-hint"
        onChange={(event) => {
          onChange(event.target.value)
        }}
      >
        {view.settings.escalationTgUserId === null && <option value="">Все администраторы группы</option>}
        {view.seniors.map((senior) => (
          <option
            key={senior.tgUserId}
            value={senior.tgUserId}
            disabled={senior.canMessage === false && senior.tgUserId !== value}
          >
            {seniorLabel(senior)}
          </option>
        ))}
      </select>
      <span className="hint" id="senior-hint">
        Этому человеку бот напишет лично. Выбрать можно участника группы, который хотя бы раз открыл {bot} и нажал
        «Старт» — иначе Telegram не даст боту написать первым.
      </span>
      <Readiness senior={view.seniors.find((senior) => senior.tgUserId === value)} />
    </div>
  )
}

function Scale({ draft, errors }: { draft: TimingDraft; errors: TimingErrors }) {
  if (hasErrors(errors)) {
    return null
  }
  const points: [number, string][] = [
    [0, 'посетитель написал'],
    [Number(draft.first), 'первое напоминание'],
    [Number(draft.second), 'второе напоминание'],
    [Number(draft.escalation), 'сообщение старшему'],
  ]
  return (
    <div>
      <p className="caption scale-title">Как это выглядит по времени:</p>
      <ol className="scale" aria-label="Порядок напоминаний">
        {points.map(([minutes, what]) => (
          <li key={what}>
            <strong>{shortTime(minutes)}</strong>
            {what}
          </li>
        ))}
      </ol>
    </div>
  )
}

function TimezoneField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const known = TIMEZONES.some((zone) => zone.value === value)
  return (
    <div className="field">
      <label htmlFor="timezone">Ваш город</label>
      <select
        className="input"
        id="timezone"
        value={value}
        aria-describedby="timezone-hint"
        onChange={(event) => {
          onChange(event.target.value)
        }}
      >
        {!known && <option value={value}>{value}</option>}
        {TIMEZONES.map((zone) => (
          <option key={zone.value} value={zone.value}>
            {zone.label}
          </option>
        ))}
      </select>
      <span className="hint" id="timezone-hint">
        {nowIn(value)}
      </span>
    </div>
  )
}

interface EditorProps {
  projectId: string
  initial: TimingView
  onProjectLost: () => void
}

/** Форма вкладки; «Отменить» возвращает последнее сохранённое */
function TimingEditor({ projectId, initial, onProjectLost }: EditorProps) {
  const [view, setView] = useState<TimingView>(initial)
  const [draft, setDraft] = useState<TimingDraft>(draftOf(initial.settings))
  const [save, setSave] = useState<SaveState>({ status: 'idle' })
  const [showErrors, setShowErrors] = useState(false)
  const errors = validateTiming(draft)
  const orderBroken = hasOrderError(errors)
  // Ошибка порядка видна сразу, как в макете; число вне пределов — после попытки сохранить
  const visible = (lines: string[] | undefined) => (showErrors || (lines && lines.length > 1) ? lines : undefined)
  const changed = !isSameDraft(draft, draftOf(view.settings))
  const busy = save.status === 'saving'
  const { defaults } = view

  const change = (patch: Partial<TimingDraft>) => {
    setDraft((current) => ({ ...current, ...patch }))
    if (!busy) {
      setSave({ status: 'idle' })
    }
  }

  const run = (request: Promise<TimingView>, done: 'saved' | 'reset') => {
    setSave({ status: 'saving' })
    request.then(
      (next) => {
        setView(next)
        setDraft(draftOf(next.settings))
        setShowErrors(false)
        setSave({ status: done })
      },
      (error: unknown) => {
        if (isNotFound(error)) {
          onProjectLost()
          return
        }
        setSave({ status: 'error', message: saveErrorText(error) })
      },
    )
  }

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (busy || !changed) {
      return
    }
    if (hasErrors(errors)) {
      setShowErrors(true)
      return
    }
    run(saveTiming(projectId, settingsOf(draft)), 'saved')
  }

  const escalation = Number(draft.escalation)
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <SaveNotice save={save} />
      <section className="card" aria-labelledby="reminders-h">
        <div className="card-head">
          <h2 id="reminders-h">Напоминания сотрудникам</h2>
        </div>
        <div className="form">
          <p className="muted">
            Если посетителю никто не ответил, бот напомнит об этом в теме обращения. Время считается от сообщения
            посетителя.
          </p>
          <NumberField
            id="first"
            label="Первое напоминание"
            unit="минут"
            value={draft.first}
            hint="Бот напишет в теме, что посетитель ждёт ответа."
            errors={visible(errors.first)}
            onChange={(first) => {
              change({ first })
            }}
          />
          <NumberField
            id="second"
            label="Второе напоминание"
            unit="минут"
            value={draft.second}
            hint="Повторное напоминание, если ответа всё ещё нет."
            errors={visible(errors.second)}
            onChange={(second) => {
              change({ second })
            }}
          />
          <NumberField
            id="escalation"
            label="Сообщение старшему"
            unit="минут"
            value={draft.escalation}
            hint="Если никто так и не ответил, бот напишет об этом в теме и отдельным личным сообщением старшему."
            errors={visible(errors.escalation)}
            extra={errors.escalation || inHours(escalation) === '' ? null : <span className="also">— {inHours(escalation)}</span>}
            onChange={(value) => {
              change({ escalation: value })
            }}
          />
          <SeniorField
            view={view}
            value={draft.senior}
            onChange={(senior) => {
              change({ senior })
            }}
          />
          <Scale draft={draft} errors={errors} />
        </div>
      </section>

      <section className="card" aria-labelledby="autoclose-h">
        <div className="card-head">
          <h2 id="autoclose-h">Автозакрытие</h2>
        </div>
        <div className="form">
          <NumberField
            id="autoclose"
            label="Закрывать обращение, если посетитель молчит"
            unit="дней"
            value={draft.autoclose}
            hint="Срок считается от последнего ответа сотрудника. Посетитель получит сообщение о закрытии; если он напишет снова, обращение откроется заново."
            errors={visible(errors.autoclose)}
            onChange={(autoclose) => {
              change({ autoclose })
            }}
          />
        </div>
      </section>

      <section className="card" aria-labelledby="timezone-h">
        <div className="card-head">
          <h2 id="timezone-h">Часовой пояс</h2>
        </div>
        <div className="form">
          <TimezoneField
            value={draft.timezone}
            onChange={(timezone) => {
              change({ timezone })
            }}
          />
          <div>
            <p className="muted timezone-uses">По этому времени мы показываем:</p>
            <ul className="list">
              <li>
                <span className="dot info" aria-hidden="true" />
                <div>время в карточке обращения, которую бот пишет в группе</div>
              </li>
              <li>
                <span className="dot info" aria-hidden="true" />
                <div>записи в журнале</div>
              </li>
              <li>
                <span className="dot info" aria-hidden="true" />
                <div>числа и дни в сводке</div>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <div className="form-foot">
        <button className="btn primary" type="submit" disabled={busy || !changed || orderBroken}>
          {busy ? 'Сохраняем…' : 'Сохранить'}
        </button>
        <button
          className="btn quiet"
          type="button"
          disabled={busy || !changed}
          onClick={() => {
            setDraft(draftOf(view.settings))
            setShowErrors(false)
            setSave({ status: 'idle' })
          }}
        >
          Отменить
        </button>
        {orderBroken && <span className="caption">Сохранить нельзя, пока сроки стоят не по порядку.</span>}
        <button
          className="btn quiet reset"
          type="button"
          disabled={busy}
          onClick={() => {
            run(resetTiming(projectId), 'reset')
          }}
        >
          Вернуть значения по умолчанию
        </button>
      </div>
      <p className="caption">
        По умолчанию: {defaults.firstReminderMinutes}, {defaults.secondReminderMinutes} и {defaults.escalationMinutes}{' '}
        минут, автозакрытие через {defaults.autocloseDays} дней, старший — владелец аккаунта.
      </p>
    </form>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем сроки…
      </p>
    )
  }
  if (state.status === 'not-found') {
    return (
      <div className="notice bad" role="alert">
        <span className="dot bad" aria-hidden="true" />
        <p>Проект не найден: его нет или он принадлежит другому аккаунту.</p>
      </div>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить сроки. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Настройки → Сроки: напоминания, старший, автозакрытие и часовой пояс */
export function TimingSettingsPage() {
  const projectId = useParams().projectId ?? ''
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getTiming(projectId, controller.signal).then(
      (view) => {
        setState({ status: 'ready', view })
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        setState(isNotFound(error) ? { status: 'not-found' } : { status: 'error', message: describeError(error) })
      },
    )
    return () => {
      controller.abort()
    }
  }, [projectId, attempt])

  if (state.status === 'ready') {
    return (
      <TimingEditor
        key={projectId}
        projectId={projectId}
        initial={state.view}
        onProjectLost={() => {
          setState({ status: 'not-found' })
        }}
      />
    )
  }
  return (
    <LoadProblem
      state={state}
      onRetry={() => {
        setState({ status: 'loading' })
        setAttempt((value) => value + 1)
      }}
    />
  )
}
