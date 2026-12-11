import { useEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { getWizard } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'

/** Как часто спрашивать сервер, миллисекунды */
export const POLL_INTERVAL_MS = 3_000

/**
 * Опрос шага мастера без обновления страницы: сразу и каждые 3 секунды, пока
 * done не скажет «конец» и пока страница открыта. Когда шаг дошёл до конца,
 * мастер перечитывается — отметки в меню обновляются.
 */
export function useWizardPoll<T>(
  load: (projectId: number) => Promise<T>,
  done: (value: T) => boolean,
): { value: T | null; problem: string | null; projectId: number | undefined } {
  const { wizard, onSaved } = useWizard()
  const projectId = wizard?.projectId
  const [value, setValue] = useState<T | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const latest = useRef({ load, done, onSaved })
  useEffect(() => { latest.current = { load, done, onSaved } })

  useEffect(() => {
    if (projectId === undefined) return undefined
    const life: { active: boolean; finished: boolean } = { active: true, finished: false }
    const alive = () => life.active
    const over = () => life.finished
    const refresh = async () => {
      if (life.finished) return
      try {
        const next = await latest.current.load(projectId)
        // Опоздавший ответ не затирает конечное состояние
        if (!alive() || over()) return
        setValue(next)
        setProblem(null)
        if (latest.current.done(next)) {
          life.finished = true
          window.clearInterval(timer)
          const fresh = await getWizard(projectId)
          if (alive()) latest.current.onSaved(fresh)
        }
      } catch (error) {
        if (alive()) setProblem(describeError(error))
      }
    }
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    void refresh()
    return () => { life.active = false; window.clearInterval(timer) }
  }, [projectId])

  return { value, problem, projectId }
}
