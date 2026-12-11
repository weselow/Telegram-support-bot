import { useEffect, useState } from 'react'
import { Outlet, useLocation, useOutletContext, useParams } from 'react-router'
import { ApiError, describeError } from '../api/client'
import { getWizard, type Wizard } from '../api/wizard'
import { ProjectNotFoundPage } from '../pages/project/ProjectNotFoundPage'
import { Brand } from './Brand'
import { CenteredCard } from './CenteredCard'
import { WIZARD_STEPS } from './navigation'

/** Какой шаг мастера открыт: по последней части адреса; /projects/new — первый */
export function currentWizardStep(pathname: string): number {
  if (pathname.endsWith('/projects/new')) {
    return 0
  }
  const last = pathname.split('/').filter(Boolean).at(-1) ?? ''
  return Math.max(
    0,
    WIZARD_STEPS.findIndex((step) => step.path === last),
  )
}

/** Что мастер передаёт шагам */
export interface WizardContext {
  /** Мастер проекта; null — проекта ещё нет (/projects/new) */
  wizard: Wizard | null
  /** Шаг сохранён: сервер вернул новое состояние мастера */
  onSaved: (wizard: Wizard) => void
}

/** Состояние мастера для шага, открытого внутри WizardLayout */
export function useWizard(): WizardContext {
  return useOutletContext<WizardContext>()
}

type LoadState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | { status: 'ready'; wizard: Wizard | null }

/** Мастер проекта из адреса; без номера проекта (/projects/new) — сразу готов, пустой */
function useWizardState(projectId: string | undefined) {
  const [state, setState] = useState<LoadState>(
    projectId === undefined ? { status: 'ready', wizard: null } : { status: 'loading' },
  )
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (projectId === undefined) {
      return undefined
    }
    const controller = new AbortController()
    getWizard(projectId, controller.signal).then(
      (wizard) => {
        setState({ status: 'ready', wizard })
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        const missing = error instanceof ApiError && error.status === 404
        setState(missing ? { status: 'missing' } : { status: 'error', message: describeError(error) })
      },
    )
    return () => {
      controller.abort()
    }
  }, [projectId, attempt])

  const retry = () => {
    setState({ status: 'loading' })
    setAttempt((value) => value + 1)
  }
  const saved = (wizard: Wizard) => {
    setState({ status: 'ready', wizard })
  }
  return { state, retry, saved }
}

function stepClass(index: number, current: number, done: boolean): string | undefined {
  if (index === current) {
    return 'now'
  }
  return done ? 'done' : undefined
}

/** Подпись шага в списке: пройденный сайт — его адрес, пройденный бот — его @адрес */
function stepNote(path: string, hint: string, wizard: Wizard | null, done: boolean): string {
  if (done && path === 'site' && wizard?.domains[0]) {
    return wizard.domains[0]
  }
  if (done && path === 'bot' && wizard?.bot) {
    return `@${wizard.bot.username}`
  }
  return hint
}

function WizardSteps({ wizard, current }: { wizard: Wizard | null; current: number }) {
  return (
    <ol className="steps">
      {WIZARD_STEPS.map((step, index) => {
        const done = wizard?.steps[step.path] ?? false
        return (
          <li
            key={step.path}
            className={stepClass(index, current, done)}
            aria-current={index === current ? 'step' : undefined}
          >
            <div>
              <strong>{step.label}</strong>
              {stepNote(step.path, step.hint, wizard, done)}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function WizardFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось открыть мастер. {message}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Мастер подключения сайта (макеты wizard-*.html): список шагов и шаг справа.
 * Для проекта из адреса берёт с сервера, какие шаги пройдены; чужой или
 * несуществующий проект — «Проект не найден».
 */
export function WizardLayout() {
  const { pathname } = useLocation()
  const { projectId } = useParams()
  const { state, retry, saved } = useWizardState(projectId)
  if (state.status === 'missing') {
    return (
      <CenteredCard>
        <ProjectNotFoundPage reason="Среди ваших проектов такого нет. Возможно, его удалили." />
      </CenteredCard>
    )
  }
  const wizard = state.status === 'ready' ? state.wizard : null
  const context: WizardContext = { wizard, onSaved: saved }
  return (
    <div className="wizard">
      <aside>
        <Brand />
        <p className="muted">
          Подключение сайта
          {wizard?.domains[0] && (
            <>
              <br />
              <strong className="medium">{wizard.domains[0]}</strong>
            </>
          )}
        </p>
        <WizardSteps wizard={wizard} current={currentWizardStep(pathname)} />
        <p className="caption">Можно закрыть страницу и вернуться позже — сделанные шаги сохранятся.</p>
      </aside>
      <main className="stack">
        {state.status === 'ready' && <Outlet context={context} />}
        {state.status === 'loading' && (
          <p className="muted" role="status">
            Загружаем мастер…
          </p>
        )}
        {state.status === 'error' && <WizardFailure message={state.message} onRetry={retry} />}
      </main>
    </div>
  )
}
