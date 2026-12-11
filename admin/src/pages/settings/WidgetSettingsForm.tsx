import { useId, type ReactNode } from 'react'
import type { WidgetSettings, WidgetSettingsView } from '../../api/widget-settings'
import {
  GREETING_MAX,
  initialOf,
  OPERATOR_NAME_MAX,
  SWATCHES,
  type FormErrors,
} from './widget-settings-form'

type Change = (patch: Partial<WidgetSettings>) => void

interface FormProps {
  settings: WidgetSettings
  bot: WidgetSettingsView['bot']
  /** Ошибки полей, которые уже пора показать */
  errors: FormErrors
  onChange: Change
}

interface SwitchProps {
  checked: boolean
  title: string
  caption: string
  onChange: (checked: boolean) => void
}

function Switch({ checked, title, caption, onChange }: SwitchProps) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked)
        }}
      />
      <i aria-hidden="true" />
      <span>
        <span className="switch-title">{title}</span>
        <br />
        <span className="caption">{caption}</span>
      </span>
    </label>
  )
}

interface SegProps<T extends string> {
  label: string
  value: T
  options: readonly { value: T; text: string }[]
  hint?: string
  onChange: (value: T) => void
}

function Seg<T extends string>({ label, value, options, hint, onChange }: SegProps<T>) {
  const labelId = useId()
  return (
    <div className="field">
      <span className="field-label" id={labelId}>
        {label}
      </span>
      <div>
        <div className="seg" role="group" aria-labelledby={labelId}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={option.value === value}
              onClick={() => {
                onChange(option.value)
              }}
            >
              {option.text}
            </button>
          ))}
        </div>
      </div>
      {hint && <span className="hint">{hint}</span>}
    </div>
  )
}

/** Поле с подсказкой или ошибкой под ним */
function FieldNote({ id, error, hint }: { id: string; error: string | undefined; hint: ReactNode }) {
  return error ? (
    <span className="field-error" id={id} role="alert">
      {error}
    </span>
  ) : (
    <span className="hint" id={id}>
      {hint}
    </span>
  )
}

function OperatorFields({ settings, bot, errors, onChange }: FormProps) {
  const nameId = useId()
  const noteId = useId()
  const fromBot = settings.useBotIdentity
  return (
    <>
      <Switch
        checked={fromBot}
        title="Брать имя и картинку у бота"
        caption={
          fromBot
            ? `Сейчас посетитель видит то же, что и в Telegram: «${bot.name}».`
            : 'Выключено: на сайте — свои имя и картинка, в Telegram у бота всё по-прежнему.'
        }
        onChange={(checked) => {
          onChange(
            checked
              ? { useBotIdentity: true }
              : { useBotIdentity: false, operatorName: settings.operatorName || bot.name }
          )
        }}
      />
      <div className="field">
        <label htmlFor={nameId}>Имя оператора</label>
        <input
          className={errors.operatorName ? 'input bad' : 'input'}
          id={nameId}
          value={fromBot ? bot.name : settings.operatorName}
          disabled={fromBot}
          maxLength={OPERATOR_NAME_MAX}
          aria-invalid={Boolean(errors.operatorName)}
          aria-describedby={noteId}
          onChange={(event) => {
            onChange({ operatorName: event.target.value })
          }}
        />
        <FieldNote
          id={noteId}
          error={errors.operatorName}
          hint={
            fromBot
              ? 'Взято у бота. Чтобы написать своё, выключите флажок выше.'
              : `Посетитель видит его в шапке чата. До ${String(OPERATOR_NAME_MAX)} знаков.`
          }
        />
      </div>
      <div className="field">
        <span className="field-label">Картинка оператора</span>
        <div className="ava-line">
          <span className="ava-stub" aria-hidden="true">
            {fromBot ? <img src={bot.avatarUrl} alt="" /> : initialOf(settings.operatorName)}
          </span>
          <span className="caption">
            {fromBot ? 'Взята у бота.' : 'Своей картинки нет — посетитель видит первую букву имени.'}
          </span>
        </div>
      </div>
    </>
  )
}

function ColorField({ settings, errors, onChange }: FormProps) {
  const inputId = useId()
  const noteId = useId()
  const current = settings.color.trim().toLowerCase()
  return (
    <div className="field">
      <label htmlFor={inputId}>Цвет шапки и кнопки</label>
      <div className="swatches">
        {SWATCHES.map((swatch) => (
          <button
            key={swatch.color}
            type="button"
            className="swatch"
            style={{ background: swatch.color }}
            aria-pressed={swatch.color === current}
            aria-label={`${swatch.name}, ${swatch.color}`}
            onClick={() => {
              onChange({ color: swatch.color })
            }}
          />
        ))}
        <input
          className={errors.color ? 'input mono bad' : 'input mono'}
          id={inputId}
          value={settings.color}
          maxLength={7}
          aria-invalid={Boolean(errors.color)}
          aria-describedby={noteId}
          onChange={(event) => {
            onChange({ color: event.target.value })
          }}
        />
      </div>
      <FieldNote id={noteId} error={errors.color} hint="Выберите образец или впишите код цвета вашего сайта." />
    </div>
  )
}

function GreetingField({ settings, errors, onChange }: FormProps) {
  const inputId = useId()
  const noteId = useId()
  return (
    <div className="field">
      <label htmlFor={inputId}>Приветствие</label>
      <textarea
        className={errors.greeting ? 'input bad' : 'input'}
        id={inputId}
        value={settings.greeting}
        maxLength={GREETING_MAX}
        placeholder="Например: Здравствуйте! Напишите ваш вопрос — ответим прямо здесь."
        aria-invalid={Boolean(errors.greeting)}
        aria-describedby={noteId}
        onChange={(event) => {
          onChange({ greeting: event.target.value })
        }}
      />
      <FieldNote
        id={noteId}
        error={errors.greeting}
        hint="Первое сообщение в чате, пока посетитель ещё ничего не написал. Пусто — стандартное приветствие проекта, его видно в образце."
      />
    </div>
  )
}

/** Поля формы «Как выглядит чат на сайте» (макет docs/saas-platform/mockups/settings-widget.html) */
export function WidgetSettingsForm(props: FormProps) {
  const { settings, onChange } = props
  return (
    <>
      <OperatorFields {...props} />
      <ColorField {...props} />
      <Seg
        label="Где стоит кнопка чата"
        value={settings.position}
        options={[
          { value: 'right', text: 'Справа внизу' },
          { value: 'left', text: 'Слева внизу' },
        ]}
        onChange={(position) => {
          onChange({ position })
        }}
      />
      <Seg
        label="Как открывается чат"
        value={settings.variant}
        options={[
          { value: 'modal', text: 'Всплывающее окно' },
          { value: 'drawer', text: 'Боковая панель' },
          { value: 'auto', text: 'Сам выберет' },
        ]}
        hint="«Сам выберет» — по ширине экрана: на большом экране всплывающее окно, на телефоне чат на весь экран."
        onChange={(variant) => {
          onChange({ variant })
        }}
      />
      <GreetingField {...props} />
      <Switch
        checked={settings.sound}
        title="Звук нового сообщения"
        caption="Короткий сигнал, когда сотрудник ответил."
        onChange={(sound) => {
          onChange({ sound })
        }}
      />
      <Switch
        checked={settings.notifications}
        title="Уведомления в браузере"
        caption="Посетитель увидит ответ, даже если ушёл на другую вкладку. Браузер сначала спросит у него разрешение."
        onChange={(notifications) => {
          onChange({ notifications })
        }}
      />
      <Switch
        checked={settings.autoOpen}
        title="Открывать чат сам при заходе на страницу"
        caption="Окно раскроется без нажатия на кнопку. На телефоне закрывает страницу целиком — включайте с осторожностью."
        onChange={(autoOpen) => {
          onChange({ autoOpen })
        }}
      />
    </>
  )
}
