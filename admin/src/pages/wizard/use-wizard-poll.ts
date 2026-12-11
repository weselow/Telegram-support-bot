import { useEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { getWizard, type Wizard } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'

/** Как часто спрашивать сервер, миллисекунды */
export const POLL_INTERVAL_MS = 3_000

/**
 * Шаг дошёл до конца: перечитать мастер, иначе отметки в меню не обновятся.
 * Не вышло — повтор через POLL_INTERVAL_MS, пока не получится. Возвращает
 * остановку: её зовут при уходе со страницы.
 */
function reloadWizardUntilSaved(
  projectId: number,
  onSaved: (wizard: Wizard) => void,
  onProblem: (problem: string | null) => void,
): () => void {
  let active = true
  let retry = 0
  const attempt = async () => {
    let fresh: Wizard
    try {
      fresh = await getWizard(projectId)
    } catch (error) {
      if (!active) return
      onProblem(describeError(error))
      retry = window.setTimeout(() => { void attempt() }, POLL_INTERVAL_MS)
      return
    }
    if (!active) return
    onProblem(null)
    onSaved(fresh)
  }
  void attempt()
  return () => {
    active = false
    window.clearTimeout(retry)
  }
}

/**
 * Опрос шага мастера без обновления страницы: сразу и каждые 3 секунды, пока
 * done не скажет «конец» и пока страница открыта. Когда шаг дошёл до конца,
 * мастер перечитывается — отметки в меню обновляются; не вышло — читается
 * снова каждые 3 секунды, пока страница открыта.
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
    let stopReloading: () => void = () => undefined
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
          stopReloading = reloadWizardUntilSaved(
            projectId,
            (fresh) => { latest.current.onSaved(fresh) },
            setProblem,
          )
        }
      } catch (error) {
        if (alive()) setProblem(describeError(error))
      }
    }
    const timer = window.setInterval(() => { void refresh() }, POLL_INTERVAL_MS)
    void refresh()
    return () => { life.active = false; window.clearInterval(timer); stopReloading() }
  }, [projectId])

  return { value, problem, projectId }
}
