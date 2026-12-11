import { useEffect, useState, type SyntheticEvent } from 'react'
import { useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import {
  getWidgetSettings,
  saveWidgetSettings,
  type WidgetSettings,
  type WidgetSettingsView,
} from '../../api/widget-settings'
import { WidgetPreview } from './WidgetPreview'
import { WidgetSettingsForm } from './WidgetSettingsForm'
import { cleanSettings, hasErrors, isSameSettings, validateWidgetSettings } from './widget-settings-form'
import '../../styles/widget-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: WidgetSettingsView }

type SaveState = { status: 'idle' | 'saving' | 'saved' } | { status: 'error'; message: string }

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function saveErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 400) {
    return 'Сервер не принял настройки: проверьте поля и попробуйте ещё раз.'
  }
  return describeError(error)
}

function SaveNotice({ save }: { save: SaveState }) {
  if (save.status === 'saved') {
    return (
      <div className="notice ok" role="status">
        <span className="dot ok" aria-hidden="true" />
        <div>
          <h3>Сохранено</h3>
          <p>Посетители увидят новый вид чата, когда откроют или обновят страницу сайта. Код на сайте менять не нужно.</p>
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

interface EditorProps {
  projectId: string
  view: WidgetSettingsView
  onProjectLost: () => void
}

/** Форма и образец; «Отменить» возвращает последнее сохранённое */
function WidgetSettingsEditor({ projectId, view, onProjectLost }: EditorProps) {
  const [saved, setSaved] = useState<WidgetSettings>(view.settings)
  const [draft, setDraft] = useState<WidgetSettings>(view.settings)
  const [save, setSave] = useState<SaveState>({ status: 'idle' })
  const [showErrors, setShowErrors] = useState(false)
  const errors = validateWidgetSettings(draft)
  const changed = !isSameSettings(draft, saved)
  const saving = save.status === 'saving'

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (saving || !changed) {
      return
    }
    if (hasErrors(errors)) {
      setShowErrors(true)
      return
    }
    setSave({ status: 'saving' })
    saveWidgetSettings(projectId, cleanSettings(draft)).then(
      (settings) => {
        setSaved(settings)
        setDraft(settings)
        setShowErrors(false)
        setSave({ status: 'saved' })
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

  return (
    <>
      <SaveNotice save={save} />
      <div className="grid-2">
        <section className="card" aria-labelledby="widget-look-h">
          <div className="card-head">
            <h2 id="widget-look-h">Как выглядит чат на сайте</h2>
          </div>
          <form className="form" onSubmit={submit} noValidate>
            <WidgetSettingsForm
              settings={draft}
              bot={view.bot}
              errors={showErrors ? errors : {}}
              onChange={(patch) => {
                setDraft((current) => ({ ...current, ...patch }))
                if (save.status !== 'saving') {
                  setSave({ status: 'idle' })
                }
              }}
            />
            <div className="form-foot">
              <button className="btn primary" type="submit" disabled={saving || !changed}>
                {saving ? 'Сохраняем…' : 'Сохранить'}
              </button>
              <button
                className="btn quiet"
                type="button"
                disabled={saving || !changed}
                onClick={() => {
                  setDraft(saved)
                  setShowErrors(false)
                  setSave({ status: 'idle' })
                }}
              >
                Отменить
              </button>
            </div>
          </form>
        </section>
        <section className="card" aria-labelledby="widget-preview-h">
          <div className="card-head">
            <h2 id="widget-preview-h">Как это увидит посетитель</h2>
          </div>
          <WidgetPreview settings={draft} bot={view.bot} defaultGreeting={view.defaultGreeting} />
          <p className="caption preview-note">
            Образец меняется сразу, как вы правите поля слева. На сайте новый вид появится после «Сохранить».
          </p>
        </section>
      </div>
    </>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем настройки виджета…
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
        <p>Не удалось загрузить настройки виджета. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Настройки → Виджет: вид чата на сайте с образцом */
export function WidgetSettingsPage() {
  const projectId = useParams().projectId ?? ''
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getWidgetSettings(projectId, controller.signal).then(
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
      <WidgetSettingsEditor
        key={projectId}
        projectId={projectId}
        view={state.view}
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
