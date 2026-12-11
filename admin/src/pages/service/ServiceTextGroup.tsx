import { SERVICE_TEXT_MAX_LENGTH, type ServiceText } from '../../api/service-settings'
import { customCaption } from './service-texts'

export interface TextRow extends ServiceText {
  label: string
  hint: string
}

interface Props {
  title: string
  items: TextRow[]
  draft: Record<string, string>
  /** Неизвестные подстановки по ключу текста */
  unknown: Record<string, string[]>
  projectCount: number
  open: boolean
  onChange: (key: string, text: string) => void
}

function fieldId(key: string): string {
  return `text-${key.replace(/\./g, '-')}`
}

function UnknownError({ id, names }: { id: string; names: string[] }) {
  const list = names.map((name) => `{${name}}`).join(', ')
  return (
    <div className="field-error" id={id} role="alert">
      <p>
        {names.length === 1 ? `В тексте есть подстановка ${list}, которой нет в списке.` : `В тексте есть подстановки ${list}, которых нет в списке.`}
      </p>
      <p>Бот не знает, чем её заменить, и уберёт её из текста.</p>
      <p>Что сделать: замените её на одну из списка выше — например, {'{name}'} — или уберите.</p>
    </div>
  )
}

/** Группа текстов: раскрывается, у каждого поля — где проекты написали свой текст */
export function ServiceTextGroup({ title, items, draft, unknown, projectCount, open, onChange }: Props) {
  return (
    <details className="card text-group" open={open}>
      <summary>{title}</summary>
      <div className="text-form">
        {items.map((item) => {
          const id = fieldId(item.key)
          const names = unknown[item.key] ?? []
          const value = draft[item.key] ?? ''
          return (
            <div className="field" key={item.key}>
              <div className="field-top">
                <label htmlFor={id}>{item.label}</label>
                <span className="caption">{customCaption(item.customProjects, projectCount)}</span>
              </div>
              {item.hint !== '' && <span className="hint">{item.hint}</span>}
              <textarea
                className={names.length > 0 ? 'input bad' : 'input'}
                id={id}
                value={value}
                maxLength={SERVICE_TEXT_MAX_LENGTH}
                placeholder={item.defaultText}
                aria-invalid={names.length > 0}
                aria-describedby={names.length > 0 ? `${id}-err` : undefined}
                onChange={(event) => {
                  onChange(item.key, event.target.value)
                }}
              />
              {names.length > 0 && <UnknownError id={`${id}-err`} names={names} />}
              {value.trim() !== item.defaultText && (
                <div>
                  <button
                    className="btn small quiet"
                    type="button"
                    onClick={() => {
                      onChange(item.key, item.defaultText)
                    }}
                  >
                    Вернуть исходный текст
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </details>
  )
}
