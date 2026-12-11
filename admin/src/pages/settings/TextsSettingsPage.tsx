import { useEffect, useState, type ReactNode, type SyntheticEvent } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import {
  CALLBACK_TEXT_MAX_LENGTH,
  getProjectTexts,
  saveProjectTexts,
  type ProjectTextsView,
} from '../../api/texts'
import { TextsGroup } from './TextsGroup'
import {
  blockedCaption,
  blockedRow,
  changesOf,
  groupTexts,
  ownText,
  problemsOf,
  savedSummary,
  TEXT_PLACEHOLDERS,
} from './texts-form'
import '../../styles/texts-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: ProjectTextsView }

type SaveState = { status: 'idle' | 'saving' | 'saved' } | { status: 'error'; message: string }

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function saveErrorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 400) {
    return 'Сервер не принял тексты: проверьте поля и попробуйте ещё раз.'
  }
  return describeError(error)
}

/** Черновик из ответа сервера: в каждом поле — текущий текст */
function draftOf(view: ProjectTextsView): Record<string, string> {
  return Object.fromEntries(view.texts.map((text) => [text.key, text.text]))
}

function SaveNotice({ save, view }: { save: SaveState; view: ProjectTextsView }) {
  if (save.status === 'saved') {
    return (
      <div className="notice ok" role="status">
        <span className="dot ok" aria-hidden="true" />
        <div>
          <h3>Сохранено</h3>
          <p>{savedSummary(view.texts.filter((text) => text.changed).length)}</p>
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

/** Что это за тексты и какие подстановки можно писать: список только для чтения */
function AboutTexts() {
  return (
    <div className="notice info">
      <span className="dot info" aria-hidden="true" />
      <div>
        <h3>Это тексты, которые бот пишет посетителю</h3>
        <p>Менять их не обязательно — всё работает и так. Если очистить поле, вернётся текст по умолчанию.</p>
        <p>Слова в фигурных скобках бот заменит сам:</p>
        <ul className="placeholder-list" aria-label="Подстановки">
          {TEXT_PLACEHOLDERS.map((item) => (
            <li key={item.name}>
              <span className="mono">{`{${item.name}}`}</span> — <span>{item.what}</span>,{' '}
              <span className="muted">{item.source}</span>
            </li>
          ))}
        </ul>
        <p>Две последние подстановки задаёт владелец сервиса — здесь ими можно только пользоваться.</p>
      </div>
    </div>
  )
}

/** Пояснения над полями — только у двух групп */
const GROUP_NOTES: Record<string, ReactNode> = {
  Приветствие: (
    <p className="muted group-note">
      Приветствие в чате на сайте меняется на вкладке <Link to="../widget">«Виджет»</Link> — там сразу видно,
      как оно выглядит.
    </p>
  ),
  'Ответы на кнопки': (
    <p className="muted group-note">
      Это всплывающие подсказки Telegram — каждая не длиннее {String(CALLBACK_TEXT_MAX_LENGTH)} знаков.
    </p>
  ),
}

interface EditorProps {
  projectId: string
  initial: ProjectTextsView
  onProjectLost: () => void
}

/** Тексты по группам; «Отменить» возвращает последнее сохранённое */
function TextsSettingsEditor({ projectId, initial, onProjectLost }: EditorProps) {
  const [view, setView] = useState(initial)
  const [draft, setDraft] = useState(() => draftOf(initial))
  const [save, setSave] = useState<SaveState>({ status: 'idle' })

  const groups = groupTexts(view.texts)
  const changes = changesOf(draft, view.texts)
  const problems = problemsOf(view.texts, draft)
  const blocked = blockedRow(groups, problems)
  const changed = Object.keys(changes).length > 0
  const saving = save.status === 'saving'

  const edit = (key: string, text: string) => {
    setDraft((current) => ({ ...current, [key]: text }))
    if (!saving) {
      setSave({ status: 'idle' })
    }
  }

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (saving || !changed || blocked !== undefined) {
      return
    }
    setSave({ status: 'saving' })
    saveProjectTexts(projectId, changes).then(
      (saved) => {
        setView(saved)
        setDraft(draftOf(saved))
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
    <form className="stack" onSubmit={submit} noValidate>
      <SaveNotice save={save} view={view} />
      <AboutTexts />
      {groups.map((group, index) => (
        <TextsGroup
          key={group.title}
          group={group}
          draft={draft}
          problems={problems}
          open={index === 0}
          note={GROUP_NOTES[group.title] ?? null}
          onChange={edit}
          onLeave={(row) => {
            if (ownText(draft[row.key] ?? '', row.defaultText) === '') {
              edit(row.key, row.defaultText)
            }
          }}
        />
      ))}
      <div className="form-foot texts-foot">
        <button className="btn primary" type="submit" disabled={saving || !changed || blocked !== undefined}>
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
        {blocked !== undefined && <span className="caption">{blockedCaption(blocked)}</span>}
      </div>
      <p className="caption">
        Ответы на кнопки для посетителя меняются здесь. Тексты для сотрудников — напоминания в группе — не
        меняются. Сроки напоминаний настраиваются на вкладке <Link to="../timing">«Сроки»</Link>.
      </p>
    </form>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем тексты…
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
        <p>Не удалось загрузить тексты. {state.status === 'error' ? state.message : ''}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Настройки → Тексты: свои тексты проекта для посетителя по группам (макет settings-texts.html) */
export function TextsSettingsPage() {
  const projectId = useParams().projectId ?? ''
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getProjectTexts(projectId, controller.signal).then(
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

  if (state.status !== 'ready') {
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
  if (state.view.texts.length === 0) {
    return (
      <div className="empty">
        <p>Здесь пока нет текстов.</p>
      </div>
    )
  }
  return (
    <TextsSettingsEditor
      key={projectId}
      projectId={projectId}
      initial={state.view}
      onProjectLost={() => {
        setState({ status: 'not-found' })
      }}
    />
  )
}
