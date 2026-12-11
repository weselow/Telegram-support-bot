import type { ReactNode } from 'react'
import {
  changedCaption,
  maxLengthOf,
  ownText,
  problemLines,
  type ProjectTextGroup,
  type ProjectTextRow,
  type TextProblem,
} from './texts-form'

interface FieldProps {
  row: ProjectTextRow
  value: string
  problem: TextProblem | null
  onChange: (key: string, text: string) => void
  /** Поле покинули: пустым его не оставляют */
  onLeave: (row: ProjectTextRow) => void
}

function fieldId(key: string): string {
  return `text-${key.replace(/\./g, '-')}`
}

/** Одно текстовое поле с пометкой «по умолчанию» или «изменён» и объяснением ошибки */
function TextField({ row, value, problem, onChange, onLeave }: FieldProps) {
  const id = fieldId(row.key)
  const own = ownText(value, row.defaultText) !== ''
  const hintId = row.hint !== '' ? `${id}-hint` : null
  const errorId = problem === null ? null : `${id}-err`
  const describedBy = [hintId, errorId].filter((part) => part !== null).join(' ')

  return (
    <div className="field">
      <div className="field-top">
        <label htmlFor={id}>{row.label}</label>
        <span className="tag">
          {own && <span className="dot info" aria-hidden="true" />}
          {own ? 'изменён' : 'по умолчанию'}
        </span>
        {own && (
          <button
            className="link-button"
            type="button"
            onClick={() => {
              onChange(row.key, row.defaultText)
            }}
          >
            Вернуть как было
          </button>
        )}
      </div>
      {row.hint !== '' && (
        <span className="hint" id={hintId ?? undefined}>
          {row.hint}
        </span>
      )}
      <textarea
        className={problem === null ? 'input' : 'input bad'}
        id={id}
        value={value}
        maxLength={maxLengthOf(row.key)}
        placeholder={row.defaultText}
        aria-invalid={problem !== null}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(row.key, event.target.value)
        }}
        onBlur={() => {
          onLeave(row)
        }}
      />
      {problem !== null && (
        <div className="field-error" id={errorId ?? undefined} role="alert">
          {problemLines(problem).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </div>
  )
}

interface Props {
  group: ProjectTextGroup
  draft: Record<string, string>
  /** Что не так с текстами, по ключу */
  problems: Record<string, TextProblem>
  open: boolean
  /** Пояснение над полями группы; null — его нет */
  note: ReactNode
  onChange: (key: string, text: string) => void
  onLeave: (row: ProjectTextRow) => void
}

/** Группа текстов: раскрывается; у группы с изменёнными текстами — пометка об этом */
export function TextsGroup({ group, draft, problems, open, note, onChange, onLeave }: Props) {
  const changed = group.items.filter((row) => ownText(draft[row.key] ?? '', row.defaultText) !== '').length

  return (
    <details className="card text-group" open={open}>
      <summary>
        {group.title}
        {changed > 0 && (
          <span className="tag">
            <span className="dot info" aria-hidden="true" />
            {changedCaption(changed)}
          </span>
        )}
      </summary>
      {note}
      <div className="text-form">
        {group.items.map((row) => (
          <TextField
            key={row.key}
            row={row}
            value={draft[row.key] ?? ''}
            problem={problems[row.key] ?? null}
            onChange={onChange}
            onLeave={onLeave}
          />
        ))}
      </div>
    </details>
  )
}
