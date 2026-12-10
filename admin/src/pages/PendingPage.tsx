import { CenteredCard } from '../layout/CenteredCard'
import { accountName } from '../session/account-label'
import { useSession } from '../session/session-context'
import { SignOutButton } from '../session/SignOutButton'

/** Заявка ещё не одобрена (макет docs/saas-platform/mockups/no-access.html) */
export function PendingPage() {
  const { state } = useSession()
  const name = state.status === 'ready' ? accountName(state.me) : ''
  return (
    <CenteredCard>
      <h1>Заявка рассматривается</h1>
      <div className="notice info text-left" role="status">
        <span className="dot info" />
        <div>
          <h3>Сервис пока открыт по приглашениям</h3>
          <p>
            Владелец сервиса посмотрит заявку и откроет доступ. Ответ придёт сообщением от
            служебного бота.
          </p>
          <p>Эту страницу можно закрыть. Когда доступ откроют, просто войдите ещё раз.</p>
        </div>
      </div>
      <p className="caption">
        Вы вошли как {name}. <SignOutButton className="link-button" />
      </p>
    </CenteredCard>
  )
}
