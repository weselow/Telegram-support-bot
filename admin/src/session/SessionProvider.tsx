import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ApiError, describeError, setUnauthorizedHandler } from '../api/client'
import { logout } from '../api/auth'
import { getMe } from '../api/me'
import { SessionContext, type Session, type SessionState } from './session-context'

/** Спросить сервер, кто вошёл; 401 — никто, другой сбой — ошибка с текстом */
async function fetchSession(): Promise<SessionState> {
  try {
    return { status: 'ready', me: await getMe() }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { status: 'signed-out' }
    }
    return { status: 'error', message: describeError(error) }
  }
}

/**
 * Держит ответ GET /api/admin/me. Любой ответ 401 из любого запроса
 * переводит сессию в «никто не вошёл» — защищённые страницы уводят на вход.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' })

  const reload = useCallback(async () => {
    const next = await fetchSession()
    setState(next)
    return next
  }, [])

  const signOut = useCallback(async () => {
    await logout()
    setState({ status: 'signed-out' })
  }, [])

  useEffect(() => {
    let active = true
    setUnauthorizedHandler(() => {
      setState({ status: 'signed-out' })
    })
    void fetchSession().then((next) => {
      if (active) {
        setState(next)
      }
    })
    return () => {
      active = false
      setUnauthorizedHandler(null)
    }
  }, [])

  const session = useMemo<Session>(() => ({ state, reload, signOut }), [state, reload, signOut])
  return <SessionContext value={session}>{children}</SessionContext>
}
