import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

interface ConfirmActionProps {
  label: string
  question: string
  confirmLabel: string
  disabled: boolean
  onConfirm: () => void
}

/**
 * Кнопка необратимого шага: сначала спрашивает прямо в строке, потом делает.
 * Вопрос открылся — фокус на «Да, …», чтобы с клавиатуры не идти к нему через
 * всю страницу; «Отмена» и Escape закрывают вопрос и возвращают фокус на кнопку.
 */
export function ConfirmAction({ label, question, confirmLabel, disabled, onConfirm }: ConfirmActionProps) {
  const [asking, setAsking] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const focusTriggerAfterCancel = useRef(false)

  useEffect(() => {
    if (asking) {
      confirmRef.current?.focus()
    } else if (focusTriggerAfterCancel.current) {
      focusTriggerAfterCancel.current = false
      triggerRef.current?.focus()
    }
  }, [asking])

  const cancel = () => {
    focusTriggerAfterCancel.current = true
    setAsking(false)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
  }

  if (!asking) {
    return (
      <button
        ref={triggerRef}
        className="btn small"
        type="button"
        disabled={disabled}
        onClick={() => {
          setAsking(true)
        }}
      >
        {label}
      </button>
    )
  }
  return (
    <div className="row" role="group" aria-label={question} onKeyDown={onKeyDown}>
      <span className="caption">{question}</span>
      <button
        ref={confirmRef}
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
      <button className="btn small quiet" type="button" onClick={cancel}>
        Отмена
      </button>
    </div>
  )
}
