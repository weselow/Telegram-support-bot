import { useState } from 'react'

interface ConfirmActionProps {
  label: string
  question: string
  confirmLabel: string
  disabled: boolean
  onConfirm: () => void
}

/** Кнопка необратимого шага: сначала спрашивает прямо в строке, потом делает */
export function ConfirmAction({ label, question, confirmLabel, disabled, onConfirm }: ConfirmActionProps) {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <button className="btn small" type="button" disabled={disabled} onClick={() => { setAsking(true) }}>
        {label}
      </button>
    )
  }
  return (
    <div className="row" role="group" aria-label={question}>
      <span className="caption">{question}</span>
      <button
        className="btn small primary"
        type="button"
        disabled={disabled}
        onClick={() => {
          setAsking(false)
          onConfirm()
        }}
      >
        {confirmLabel}
      </button>
      <button className="btn small quiet" type="button" onClick={() => { setAsking(false) }}>
        Отмена
      </button>
    </div>
  )
}
