import { Outlet, useLocation } from 'react-router'
import { Brand } from './Brand'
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

/** Мастер подключения сайта (макеты wizard-*.html): список шагов и шаг справа */
export function WizardLayout() {
  const { pathname } = useLocation()
  const current = currentWizardStep(pathname)
  return (
    <div className="wizard">
      <aside>
        <Brand />
        <p className="muted">Подключение сайта</p>
        <ol className="steps">
          {WIZARD_STEPS.map((step, index) => (
            <li
              key={step.path}
              className={index < current ? 'done' : index === current ? 'now' : undefined}
              aria-current={index === current ? 'step' : undefined}
            >
              <div>
                <strong>{step.label}</strong>
                {step.hint}
              </div>
            </li>
          ))}
        </ol>
        <p className="caption">
          Можно закрыть страницу и вернуться позже — сделанные шаги сохранятся.
        </p>
      </aside>
      <main className="stack">
        <Outlet />
      </main>
    </div>
  )
}
