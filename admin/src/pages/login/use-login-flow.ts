import { useCallback, useEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { getLoginStatus, startLogin } from '../../api/auth'

/** Как часто страница спрашивает сервер, подтверждён ли вход */
export const LOGIN_POLL_INTERVAL_MS = 2000

/**
 * Шаги входа: начало, готовим ссылку, ждём нажатия в боте (ссылка ещё не
 * открыта или уже открыта), итог без входа и ошибка запроса ссылки.
 * connectionLost — последний опрос не дошёл до сервера, опрос продолжается.
 */
export type LoginFlowState =
  | { step: 'start' }
  | { step: 'creating' }
  | {
      step: 'waiting' | 'opened'
      link: string
      expiresInSeconds: number
      connectionLost: boolean
    }
  | { step: 'rejected' | 'blocked' | 'failed' | 'expired' }
  | { step: 'error'; message: string }

export interface LoginFlow {
  state: LoginFlowState
  /** Получить ссылку на бота и начать опрос */
  begin: () => Promise<void>
}

/**
 * Вход через служебного бота: POST /login даёт ссылку, дальше раз в
 * LOGIN_POLL_INTERVAL_MS — GET /login/status. Опрос идёт, пока вход не решён,
 * и останавливается, когда страница закрыта (компонент снят).
 */
export function useLoginFlow(onConfirmed: () => void): LoginFlow {
  const [state, setState] = useState<LoginFlowState>({ step: 'start' })
  const confirmedRef = useRef(onConfirmed)

  useEffect(() => {
    confirmedRef.current = onConfirmed
  }, [onConfirmed])

  const begin = useCallback(async () => {
    setState({ step: 'creating' })
    try {
      const login = await startLogin()
      setState({
        step: 'waiting',
        link: login.link,
        expiresInSeconds: login.expiresInSeconds,
        connectionLost: false,
      })
    } catch (error) {
      setState({ step: 'error', message: describeError(error) })
    }
  }, [])

  useEffect(() => {
    if (state.step !== 'waiting' && state.step !== 'opened') {
      return undefined
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      getLoginStatus(controller.signal).then(
        (status) => {
          if (status === 'confirmed') {
            confirmedRef.current()
          } else if (status === 'waiting' || status === 'opened') {
            setState({ ...state, step: status, connectionLost: false })
          } else {
            setState({ step: status })
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            // Сбой одного опроса не прерывает вход: следующий опрос через тот же срок
            console.warn('Login status poll failed', error)
            setState({ ...state, connectionLost: true })
          }
        },
      )
    }, LOGIN_POLL_INTERVAL_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [state])

  return { state, begin }
}
