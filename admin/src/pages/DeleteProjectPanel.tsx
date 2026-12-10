import { useState, type SyntheticEvent } from 'react'
import { ApiError, describeError } from '../api/client'
import { deleteProject, type ProjectSummary } from '../api/projects'

interface Props {
  project: ProjectSummary
  /** Проект удалён (или его уже не было) */
  onDeleted: () => void
  onCancel: () => void
}

/** Текст отказа сервера для человека */
function refusalText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'PROJECT_PROTECTED') {
    return 'Этот проект удалить нельзя: через него работают сайты, подключённые до кабинета.'
  }
  if (error instanceof ApiError && error.code === 'CONFIRM_NAME_MISMATCH') {
    return 'Название не совпало с названием проекта. Проверьте и введите ещё раз.'
  }
  return describeError(error)
}

/**
 * Подтверждение удаления проекта (макет docs/saas-platform/mockups/settings-site.html):
 * что удалится, что останется, ввод названия. Кнопка удаления включается,
 * только когда название совпало.
 */
export function DeleteProjectPanel({ project, onDeleted, onCancel }: Props) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches = typed.trim() === project.name
  const bot = project.connection ? `бот @${project.connection.botUsername}` : 'бот'

  function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (!matches || busy) {
      return
    }
    setBusy(true)
    setError(null)
    deleteProject(project.id, typed.trim()).then(onDeleted, (failure: unknown) => {
      if (failure instanceof ApiError && failure.status === 404) {
        onDeleted()
        return
      }
      setBusy(false)
      setError(refusalText(failure))
    })
  }

  return (
    <section
      className="notice bad"
      role="alertdialog"
      aria-labelledby="delete-project-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
    >
      <span className="dot bad" aria-hidden="true" />
      <form className="stack delete-project" onSubmit={submit}>
        <div>
          <h2 id="delete-project-title">Удалить проект «{project.name}»?</h2>
          <p>
            Вместе с проектом удалятся: вся переписка с посетителями, список лидов, журнал, настройки и
            связка с ботом. Чат на сайте перестанет открываться. Вернуть это будет нельзя — запасной копии у
            нас не останется.
          </p>
          <p className="muted">
            Останутся у вас: {bot} и группа в Telegram со всеми темами — их мы не трогаем. Код с сайта нужно
            будет убрать самим.
          </p>
          <p>
            <strong className="medium">Что сделать:</strong> если уверены, введите название проекта и
            нажмите «Удалить навсегда».
          </p>
        </div>
        <div className="field">
          <label htmlFor="delete-project-name">Название проекта — «{project.name}»</label>
          <input
            className="input"
            id="delete-project-name"
            autoComplete="off"
            autoFocus
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value)
            }}
          />
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button className="btn danger" type="submit" disabled={!matches || busy}>
            Удалить навсегда
          </button>
          <button className="btn" type="button" onClick={onCancel}>
            Не удалять
          </button>
          <span className="caption">Кнопка включится, когда название совпадёт.</span>
        </div>
      </form>
    </section>
  )
}
