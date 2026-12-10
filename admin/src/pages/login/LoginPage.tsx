import { Navigate, useSearchParams } from 'react-router'
import { CenteredCard } from '../../layout/CenteredCard'
import { safeReturnPath } from '../../session/return-path'
import { useSession } from '../../session/session-context'
import { useLoginFlow, type LoginFlowState } from './use-login-flow'

/** Экран входа (макет docs/saas-platform/mockups/login.html) */
export function LoginPage() {
  const session = useSession()
  const [searchParams] = useSearchParams()
  const flow = useLoginFlow(session.reload)

  if (session.state.status === 'ready') {
    return <Navigate to={safeReturnPath(searchParams.get('next'))} replace />
  }
  return (
    <CenteredCard>
      <LoginStep
        state={flow.state}
        onBegin={() => void flow.begin()}
        onRetryOpen={() => void flow.retryOpen()}
      />
    </CenteredCard>
  )
}

interface StepProps {
  state: LoginFlowState
  onBegin: () => void
}

function LoginStep({ state, onBegin, onRetryOpen }: StepProps & { onRetryOpen: () => void }) {
  switch (state.step) {
    case 'start':
    case 'creating':
    case 'error':
      return <StartStep state={state} onBegin={onBegin} />
    case 'waiting':
    case 'opened':
      return <WaitStep {...state} />
    case 'opening':
      return (
        <>
          <h1>Вход подтверждён</h1>
          <p className="muted" role="status">
            Открываем кабинет…
          </p>
        </>
      )
    case 'notOpened':
      return <NotOpenedStep message={state.message} onBegin={onBegin} onRetryOpen={onRetryOpen} />
    default:
      return <OutcomeStep step={state.step} onBegin={onBegin} />
  }
}

function StartStep({ state, onBegin }: StepProps) {
  const creating = state.step === 'creating'
  return (
    <>
      <h1>Вход в кабинет</h1>
      <p className="muted">
        Посетители пишут в чат на вашем сайте, а вы отвечаете им из Telegram. В кабинете чат
        подключается и настраивается.
      </p>
      {state.step === 'error' && (
        <div className="notice bad" role="alert">
          <span className="dot bad" />
          <p>{state.message}</p>
        </div>
      )}
      <div>
        <button className="btn primary large" type="button" disabled={creating} onClick={onBegin}>
          {creating ? 'Готовим ссылку…' : 'Войти через Telegram'}
        </button>
      </div>
      <p className="caption">Пароль не нужен — вход подтверждается в Telegram.</p>
    </>
  )
}

interface WaitProps {
  step: 'waiting' | 'opened'
  link: string
  expiresInSeconds: number
  connectionLost: boolean
}

function WaitStep({ step, link, expiresInSeconds, connectionLost }: WaitProps) {
  const minutes = Math.max(1, Math.round(expiresInSeconds / 60))
  return (
    <>
      <h1>Подтвердите вход в Telegram</h1>
      <p className="muted">
        Откройте служебного бота, нажмите в нём «Старт», а потом «Войти». Кабинет откроется на
        этой странице сам.
      </p>
      <div>
        <a className="btn primary large" href={link} target="_blank" rel="noopener noreferrer">
          Открыть Telegram
        </a>
      </div>
      <div className="notice info text-left" role="status">
        <span className="pulse" />
        <div>
          {step === 'waiting' ? (
            <>
              <h3>Ждём подтверждения</h3>
              <p>Страницу обновлять не нужно.</p>
            </>
          ) : (
            <>
              <h3>Бот открыт</h3>
              <p>Нажмите в нём «Войти» — кабинет откроется здесь.</p>
            </>
          )}
          {connectionLost && <p>Связь с сервером прервалась, пробуем ещё раз…</p>}
        </div>
      </div>
      <p className="caption">Ссылка для входа действует {minutes} мин.</p>
    </>
  )
}

interface NotOpenedProps {
  message: string
  onBegin: () => void
  onRetryOpen: () => void
}

function NotOpenedStep({ message, onBegin, onRetryOpen }: NotOpenedProps) {
  return (
    <>
      <h1>Кабинет не открылся</h1>
      <div className="notice bad text-left" role="alert">
        <span className="dot bad" />
        <p>{message}</p>
      </div>
      <div className="row">
        <button className="btn primary large" type="button" onClick={onRetryOpen}>
          Попробовать снова
        </button>
        <button className="btn large" type="button" onClick={onBegin}>
          Новая ссылка
        </button>
      </div>
    </>
  )
}

const OUTCOMES = {
  rejected: {
    title: 'Вход отклонён',
    reason: 'В боте нажали «Это не я», и ссылка перестала действовать.',
    hint: 'Если входили вы — получите новую ссылку.',
  },
  expired: {
    title: 'Ссылка для входа устарела',
    reason:
      'За отведённое время вход в боте не подтвердили. Срок короткий, чтобы по старой ссылке не вошёл посторонний.',
    hint: 'Получите новую ссылку и нажмите «Войти» в боте.',
  },
  blocked: {
    title: 'Доступ закрыт',
    reason: 'Владелец сервиса закрыл доступ для этого аккаунта Telegram.',
    hint: 'Напишите служебному боту — сообщение получит владелец сервиса.',
  },
  failed: {
    title: 'Войти не получилось',
    reason: 'Бот не смог подтвердить вход.',
    hint: 'Попробуйте ещё раз через минуту.',
  },
} as const

function OutcomeStep({ step, onBegin }: { step: keyof typeof OUTCOMES; onBegin: () => void }) {
  const outcome = OUTCOMES[step]
  return (
    <>
      <h1>Вход не подтверждён</h1>
      <div className="notice bad text-left" role="alert">
        <span className="dot bad" />
        <div>
          <h3>{outcome.title}</h3>
          <p>{outcome.reason}</p>
          <p>{outcome.hint}</p>
        </div>
      </div>
      {step !== 'blocked' && (
        <div>
          <button className="btn primary large" type="button" onClick={onBegin}>
            Новая ссылка
          </button>
        </div>
      )}
    </>
  )
}
