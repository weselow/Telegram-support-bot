import { useEffect, useState, type SyntheticEvent } from 'react'
import { ApiError, describeError } from '../../api/client'
import {
  getServiceSettings,
  saveServiceSettings,
  type ServiceSettingsInput,
  type ServiceSettingsView,
  type ServiceSubstitutions,
} from '../../api/service-settings'
import { ServiceTextGroup } from './ServiceTextGroup'
import { SubstitutionsCard } from './SubstitutionsCard'
import { groupTexts, projectsText, unknownPlaceholders } from './service-texts'
import './invites.css'
import './service-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: ServiceSettingsView }

type SaveState = { status: 'idle' | 'saving' | 'saved' } | { status: 'error'; message: string }

/** Черновик формы из ответа сервера */
function draftOf(view: ServiceSettingsView): ServiceSettingsInput {
  return {
    substitutions: view.substitutions,
    texts: Object.fromEntries(view.texts.map((text) => [text.key, text.text])),
  }
}

function isSameDraft(a: ServiceSettingsInput, b: ServiceSettingsInput): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Неизвестные подстановки по ключам текстов; пусто — сохранять можно */
function findUnknown(texts: Record<string, string>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(texts)
      .map(([key, text]) => [key, unknownPlaceholders(text)] as const)
      .filter(([, names]) => names.length > 0),
  )
}

function saveErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'UNKNOWN_PLACEHOLDERS') {
    return 'Сервер нашёл подстановку не из списка. Проверьте фигурные скобки в текстах.'
  }
  if (error instanceof ApiError && error.status === 400) {
    return 'Сервер не принял тексты: проверьте поля и попробуйте ещё раз.'
  }
  return describeError(error)
}

function SaveNotice({ save, view }: { save: SaveState; view: ServiceSettingsView }) {
  if (save.status === 'saved') {
    return (
      <div className="notice ok" role="status">
        <span className="dot ok" aria-hidden="true" />
        <div>
          <h3>Сохранено</h3>
          <p>
            Новые тексты уже действуют во всех проектах, где владельцы не написали свои. Всего в сервисе{' '}
            {projectsText(view.projectCount)}; у кого текст свой — видно над каждым полем.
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

/** Подстановки и тексты; «Отменить» возвращает последнее сохранённое */
function ServiceSettingsEditor({ initial }: { initial: ServiceSettingsView }) {
  const [view, setView] = useState(initial)
  const [draft, setDraft] = useState(() => draftOf(initial))
  const [save, setSave] = useState<SaveState>({ status: 'idle' })
  const unknown = findUnknown(draft.texts)
  const hasUnknown = Object.keys(unknown).length > 0
  const changed = !isSameDraft(draft, draftOf(view))
  const saving = save.status === 'saving'

  const edit = (patch: Partial<ServiceSettingsInput>) => {
    setDraft((current) => ({ ...current, ...patch }))
    if (!saving) {
      setSave({ status: 'idle' })
    }
  }

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (saving || !changed || hasUnknown) {
      return
    }
    setSave({ status: 'saving' })
    saveServiceSettings(draft).then(
      (saved) => {
        setView(saved)
        setDraft(draftOf(saved))
        setSave({ status: 'saved' })
      },
      (error: unknown) => {
        setSave({ status: 'error', message: saveErrorText(error) })
      },
    )
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <SaveNotice save={save} view={view} />
      <SubstitutionsCard
        values={draft.substitutions}
        onChange={(patch: Partial<ServiceSubstitutions>) => {
          edit({ substitutions: { ...draft.substitutions, ...patch } })
        }}
      />
      <div className="notice info">
        <span className="dot info" aria-hidden="true" />
        <div>
          <h3>Тексты по умолчанию</h3>
          <p>
            Их получает каждый новый проект. Владелец проекта может переписать любой текст у себя — тогда ваш
            вариант на его проект не влияет.
          </p>
          <p>Правка здесь сразу меняет текст во всех проектах, где его не трогали. Пустое поле — вернётся исходный текст.</p>
        </div>
      </div>
      {groupTexts(view.texts).map((group, index) => (
        <ServiceTextGroup
          key={group.title}
          title={group.title}
          items={group.items}
          draft={draft.texts}
          unknown={unknown}
          projectCount={view.projectCount}
          open={index === 0}
          onChange={(key, text) => {
            edit({ texts: { ...draft.texts, [key]: text } })
          }}
        />
      ))}
      <div className="form-foot service-foot">
        <button className="btn primary" type="submit" disabled={saving || !changed || hasUnknown}>
          {saving ? 'Сохраняем…' : 'Сохранить'}
        </button>
        <button
          className="btn quiet"
          type="button"
          disabled={saving || !changed}
          onClick={() => {
            setDraft(draftOf(view))
            setSave({ status: 'idle' })
          }}
        >
          Отменить
        </button>
        <span className="caption">
          Тексты для сотрудников — напоминания в группе и ответы на кнопки — пока общие и отсюда не меняются.
        </span>
      </div>
    </form>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем настройки сервиса…
      </p>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить настройки сервиса. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Настройки сервиса: подстановки и тексты по умолчанию (макет docs/saas-platform/mockups/service-settings.html) */
export function ServiceSettingsPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getServiceSettings(controller.signal).then(
      (view) => {
        setState({ status: 'ready', view })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: describeError(error) })
        }
      },
    )
    return () => {
      controller.abort()
    }
  }, [attempt])

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Настройки сервиса</h1>
          <p className="muted">Общие для всех проектов. Этот экран видите только вы — владелец сервиса.</p>
        </div>
      </div>
      {state.status === 'ready' ? (
        <ServiceSettingsEditor initial={state.view} />
      ) : (
        <LoadProblem
          state={state}
          onRetry={() => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          }}
        />
      )}
    </div>
  )
}
