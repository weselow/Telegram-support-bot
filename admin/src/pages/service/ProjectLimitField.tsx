import { useId, useState, type SyntheticEvent } from 'react'
import { PROJECT_LIMIT_MAX } from '../../api/invites'

interface ProjectLimitFieldProps {
  /** Кого правим — для подписи поля и кнопки */
  who: string
  /** Своё число аккаунта; null — действует общий */
  customLimit: number | null
  defaultLimit: number
  busy: boolean
  /** Новое значение поля: целое число, null — пустое поле (общий предел), NaN — не годится */
  onSave: (limit: number | null) => void
}

/** Только десятичные цифры, 0..PROJECT_LIMIT_MAX; пустое поле — null; прочее («0x10», «1e1», «5.0») — NaN */
function parseLimit(draft: string): number | null {
  const text = draft.trim()
  if (text === '') {
    return null
  }
  if (!/^\d+$/.test(text)) {
    return Number.NaN
  }
  const value = Number(text)
  return value <= PROJECT_LIMIT_MAX ? value : Number.NaN
}

/**
 * Предел проектов в строке аккаунта: своё число или пусто (общий предел, он же
 * в подсказке поля). Кнопка «Сохранить» — только когда число изменилось
 * («07» при своём 7 — не изменение). Поле не пересоздаётся и на время запроса
 * только «для чтения», поэтому фокус после сохранения по Enter остаётся в нём.
 */
export function ProjectLimitField({ who, customLimit, defaultLimit, busy, onSave }: ProjectLimitFieldProps) {
  const [draft, setDraft] = useState(customLimit === null ? '' : String(customLimit))
  const [shownLimit, setShownLimit] = useState(customLimit)
  const [invalid, setInvalid] = useState(false)
  const hintId = useId()
  if (shownLimit !== customLimit) {
    setShownLimit(customLimit)
    setDraft(customLimit === null ? '' : String(customLimit))
  }
  const parsed = parseLimit(draft)
  const changed = parsed !== customLimit

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (busy || !changed) {
      return
    }
    setInvalid(parsed !== null && Number.isNaN(parsed))
    onSave(parsed)
  }

  return (
    <form className="limit-field" onSubmit={submit}>
      <input
        className={invalid ? 'input bad' : 'input'}
        type="text"
        inputMode="numeric"
        size={3}
        value={draft}
        placeholder={String(defaultLimit)}
        aria-label={`Предел проектов ${who}`}
        aria-invalid={invalid}
        aria-describedby={invalid ? hintId : undefined}
        readOnly={busy}
        onChange={(event) => {
          setDraft(event.target.value)
          setInvalid(false)
        }}
      />
      {invalid && (
        <span id={hintId} className="caption limit-error">
          Целое число от 0 до {PROJECT_LIMIT_MAX}
        </span>
      )}
      {changed && (
        <button
          className="btn small"
          type="submit"
          disabled={busy}
          aria-label={`Сохранить предел проектов ${who}`}
        >
          Сохранить
        </button>
      )}
    </form>
  )
}
