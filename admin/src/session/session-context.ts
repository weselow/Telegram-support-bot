import { createContext, useContext } from 'react'
import type { Me } from '../api/me'

/** Кто вошёл: ещё проверяем, никто, сбой проверки или известный аккаунт */
export type SessionState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'error'; message: string }
  | { status: 'ready'; me: Me }

export interface Session {
  state: SessionState
  /** Заново спросить сервер, кто вошёл; возвращает итог проверки */
  reload: () => Promise<SessionState>
  /** Выйти: гасит сессию на сервере; бросает ApiError, если сервер не ответил */
  signOut: () => Promise<void>
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) {
    throw new Error('useSession is used outside SessionProvider')
  }
  return session
}
