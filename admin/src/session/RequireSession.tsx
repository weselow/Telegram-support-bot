import { Navigate, Outlet, useLocation } from 'react-router'
import { CenteredCard } from '../layout/CenteredCard'
import { PendingPage } from '../pages/PendingPage'
import { loginPathFor } from './return-path'
import { useSession } from './session-context'

/**
 * Ворота кабинета: пускает дальше только вошедшего. Заявка, которую ещё
 * не одобрили, видит экран ожидания; владелец сервиса проходит всегда.
 */
export function RequireSession() {
  const { state, reload } = useSession()
  const { pathname, search, hash } = useLocation()

  switch (state.status) {
    case 'loading':
      return (
        <CenteredCard>
          <p className="muted" role="status">
            Открываем кабинет…
          </p>
        </CenteredCard>
      )
    case 'signed-out':
      return <Navigate to={loginPathFor(pathname + search + hash)} replace />
    case 'error':
      return (
        <CenteredCard>
          <h1>Кабинет не открылся</h1>
          <div className="notice bad" role="alert">
            <span className="dot bad" />
            <p>{state.message}</p>
          </div>
          <div>
            <button className="btn primary" type="button" onClick={() => void reload()}>
              Попробовать снова
            </button>
          </div>
        </CenteredCard>
      )
    case 'ready': {
      const { account, role } = state.me
      if (account.status === 'PENDING' && role !== 'service_owner') {
        return <PendingPage />
      }
      return <Outlet />
    }
  }
}
