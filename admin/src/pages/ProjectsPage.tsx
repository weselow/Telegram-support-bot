import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { describeError } from '../api/client'
import { listProjects, type ProjectList, type ProjectSummary } from '../api/projects'
import { DeleteProjectPanel } from './DeleteProjectPanel'
import '../styles/projects.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: ProjectList }

/** Форма слова по числу: 1 проект, 2 проекта, 5 проектов */
export function plural(count: number, one: string, few: string, many: string): string {
  const last = count % 10
  const lastTwo = count % 100
  if (last === 1 && lastTwo !== 11) {
    return one
  }
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) {
    return few
  }
  return many
}

/** «3 из 5 проектов», «1 из 1 проекта» */
function usageText({ used, max }: ProjectList['limit']): string {
  return `${String(used)} из ${String(max)} ${plural(max, 'проекта', 'проектов', 'проектов')}`
}

function openTicketsText(count: number): string {
  if (count === 0) {
    return 'Открытых обращений нет'
  }
  const word = plural(count, 'открытое обращение', 'открытых обращения', 'открытых обращений')
  return `${String(count)} ${word}`
}

const BROKEN_TEXT = {
  TOKEN_REVOKED: 'Токен бота больше не действует — бот не получает сообщения. Подключите бота заново.',
  GROUP_LOST: 'Бот потерял группу поддержки или права в ней — обращения не доходят до сотрудников.',
} as const

/** Что показать в карточке о состоянии проекта */
function cardState(project: ProjectSummary) {
  const { connection } = project
  if (!connection?.hasGroup) {
    return {
      dot: 'wait',
      title: 'Подключение не закончено',
      note: connection ? 'Осталось привязать группу в Telegram' : 'Осталось подключить бота',
      unfinished: true,
    }
  }
  if (connection.status !== 'ACTIVE') {
    return { dot: 'bad', title: 'Связь сломана', note: BROKEN_TEXT[connection.status], unfinished: false }
  }
  return { dot: 'ok', title: 'Всё подключено', note: openTicketsText(project.openTickets), unfinished: false }
}

interface ProjectCardProps {
  project: ProjectSummary
  /** button — кнопка «Удалить…»: на неё вернётся фокус, когда окно закроют */
  onDelete: (button: HTMLButtonElement) => void
}

function ProjectCard({ project, onDelete }: ProjectCardProps) {
  const state = cardState(project)
  const broken = state.dot === 'bad'
  return (
    <article className={broken ? 'card project-card broken' : 'card project-card'}>
      <div>
        <h2>
          <Link to={`/projects/${String(project.id)}/summary`}>{project.name}</Link>
        </h2>
        {project.domain && <span className="caption">{project.domain}</span>}
      </div>
      <div className="row">
        <span className={`dot ${state.dot}`} aria-hidden="true" />
        <span>{state.title}</span>
      </div>
      <p className="muted">{state.note}</p>
      {state.unfinished && (
        <Link className="btn primary small" to={`/projects/${String(project.id)}/setup`}>
          Продолжить
        </Link>
      )}
      {project.deletable && (
        <button
          className="btn quiet small delete-project-button"
          type="button"
          aria-label={`Удалить проект «${project.name}»`}
          onClick={(event) => {
            onDelete(event.currentTarget)
          }}
        >
          Удалить…
        </button>
      )}
    </article>
  )
}

function LimitNotice({ limit }: { limit: ProjectList['limit'] }) {
  const places = plural(limit.used, 'место', 'места', 'мест')
  return (
    <div className="notice info" role="status">
      <span className="dot info" aria-hidden="true" />
      <div>
        <h2>
          Больше сайтов добавить нельзя: занято {limit.used} {places} из {limit.max}
        </h2>
        <p>Столько проектов разрешено одному аккаунту. Те, что уже подключены, работают как раньше.</p>
        <p>
          <strong className="medium">Что сделать:</strong> напишите служебному боту, через который вы
          входите в кабинет, сколько сайтов вам нужно, — владелец сервиса увеличит число. Или удалите
          проект, который больше не нужен.
        </p>
      </div>
    </div>
  )
}

function EmptyProjects() {
  return (
    <section className="card">
      <div className="empty">
        <h2>Подключите первый сайт</h2>
        <p>
          Пять шагов, около 10 минут: сайт, бот, группа в Telegram, строка кода на сайт и первое
          сообщение для проверки.
        </p>
        <Link className="btn primary large" to="/projects/new">
          Добавить сайт
        </Link>
      </div>
    </section>
  )
}

interface ProjectsViewProps {
  list: ProjectList
  deleting: ProjectSummary | null
  deletedName: string | null
  onDelete: (project: ProjectSummary, button: HTMLButtonElement) => void
  onCancel: () => void
  onDeleted: (project: ProjectSummary) => void
}

function ProjectsView({ list, deleting, deletedName, onDelete, onCancel, onDeleted }: ProjectsViewProps) {
  const limitReached = list.limit.used >= list.limit.max
  const empty = list.projects.length === 0
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Проекты</h1>
          <p className="muted">
            {empty && !limitReached
              ? 'Проект — это один сайт с чатом, свой бот и своя группа в Telegram.'
              : usageText(list.limit)}
          </p>
        </div>
        {!empty && !limitReached && (
          <Link className="btn primary" to="/projects/new">
            Добавить сайт
          </Link>
        )}
      </div>
      {deletedName !== null && (
        <div className="notice ok" role="status">
          <span className="dot ok" aria-hidden="true" />
          <p>Проект «{deletedName}» удалён.</p>
        </div>
      )}
      {deleting && (
        <DeleteProjectPanel
          key={deleting.id}
          project={deleting}
          onDeleted={() => {
            onDeleted(deleting)
          }}
          onCancel={onCancel}
        />
      )}
      {limitReached && <LimitNotice limit={list.limit} />}
      {empty && !limitReached && <EmptyProjects />}
      {!empty && (
        <div className="projects">
          {list.projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              onDelete={(button) => {
                onDelete(project, button)
              }}
            />
          ))}
        </div>
      )}
    </>
  )
}

/** Все проекты аккаунта (макет docs/saas-platform/mockups/projects.html) */
export function ProjectsPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null)
  const [deletedName, setDeletedName] = useState<string | null>(null)
  const deleteButton = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    listProjects(controller.signal).then(
      (list) => {
        setState({ status: 'ready', list })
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

  if (state.status === 'ready') {
    return (
      <ProjectsView
        list={state.list}
        deleting={deleting}
        deletedName={deletedName}
        onDelete={(project, button) => {
          deleteButton.current = button
          setDeletedName(null)
          setDeleting(project)
        }}
        onCancel={() => {
          setDeleting(null)
          deleteButton.current?.focus()
          deleteButton.current = null
        }}
        onDeleted={(project) => {
          deleteButton.current = null
          setDeleting(null)
          setDeletedName(project.name)
          setAttempt((value) => value + 1)
        }}
      />
    )
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Проекты</h1>
        </div>
      </div>
      {state.status === 'loading' ? (
        <p className="muted" role="status">
          Загружаем проекты…
        </p>
      ) : (
        <div className="notice bad" role="alert">
          <span className="dot bad" aria-hidden="true" />
          <div className="stack">
            <p>Не удалось загрузить проекты. {state.message}</p>
            <div>
              <button
                className="btn small"
                type="button"
                onClick={() => {
                  setState({ status: 'loading' })
                  setAttempt((value) => value + 1)
                }}
              >
                Повторить
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
