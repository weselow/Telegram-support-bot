import { useState, type SyntheticEvent } from 'react'
import { PROJECT_LIMIT_MAX } from '../../api/invites'

interface ProjectLimitFieldProps {
  /** Кого правим — для подписи поля */
  who: string
  /** Своё число аккаунта; null — действует общий */
  customLimit: number | null
  defaultLimit: number
  busy: boolean
  /** Новое значение поля: целое число, null — пустое поле (общий предел), NaN — не годится */
  onSave: (limit: number | null) => void
}

/** Целое 0..PROJECT_LIMIT_MAX; пустое поле — null; прочее — NaN */
function parseLimit(draft: string): number | null {
  const text = draft.trim()
  if (text === '') {
    return null
  }
  const value = Number(text)
  return Number.isInteger(value) && value >= 0 && value <= PROJECT_LIMIT_MAX ? value : Number.NaN
}

/**
 * Предел проектов в строке аккаунта: своё число или пусто (общий предел, он же
 * в подсказке поля). Кнопка «Сохранить» — только когда значение изменилось.
 * После сохранения строку перерисовывает свежий список: ключ поля — сохранённое число.
 */
export function ProjectLimitField({ who, customLimit, defaultLimit, busy, onSave }: ProjectLimitFieldProps) {
  const saved = customLimit === null ? '' : String(customLimit)
  const [draft, setDraft] = useState(saved)
  const changed = draft.trim() !== saved

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (changed) {
      onSave(parseLimit(draft))
    }
  }

  return (
    <form className="limit-field" onSubmit={submit}>
      <input
        className="input"
        type="text"
        inputMode="numeric"
        size={3}
        value={draft}
        placeholder={String(defaultLimit)}
        aria-label={`Предел проектов ${who}`}
        disabled={busy}
        onChange={(event) => {
          setDraft(event.target.value)
        }}
      />
      {changed && (
        <button className="btn small" type="submit" disabled={busy}>
          Сохранить
        </button>
      )}
    </form>
  )
}
