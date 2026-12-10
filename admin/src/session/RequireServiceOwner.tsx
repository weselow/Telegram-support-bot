import { Outlet } from 'react-router'
import { NotFoundPage } from '../pages/NotFoundPage'
import { useSession } from './session-context'

/** Разделы владельца сервиса: остальным они не видны и не открываются */
export function RequireServiceOwner() {
  const { state } = useSession()
  if (state.status !== 'ready' || state.me.role !== 'service_owner') {
    return <NotFoundPage />
  }
  return <Outlet />
}
