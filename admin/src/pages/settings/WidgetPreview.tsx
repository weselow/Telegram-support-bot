import type { CSSProperties } from 'react'
import type { WidgetSettings, WidgetSettingsView } from '../../api/widget-settings'
import { initialOf, isColor, shownName, STANDARD_COLOR, takesBotIdentity } from './widget-settings-form'

interface WidgetPreviewProps {
  settings: WidgetSettings
  bot: WidgetSettingsView['bot']
  /** Приветствие, которое уйдёт посетителю при пустом поле */
  defaultGreeting: string
}

const VARIANT_TEXT = {
  auto: 'окно по ширине экрана',
  modal: 'всплывающее окно',
  drawer: 'боковая панель',
} as const

/** Образец: страница сайта с открытым окном чата, меняется вместе с полями формы */
export function WidgetPreview({ settings, bot, defaultGreeting }: WidgetPreviewProps) {
  const color = isColor(settings.color) ? settings.color.trim() : STANDARD_COLOR
  const name = shownName(settings, bot.name)
  const greeting = settings.greeting.trim() || defaultGreeting
  const side = settings.position === 'left' ? 'слева' : 'справа'
  const classes = ['pv', settings.position === 'left' ? 'left' : '', settings.variant === 'drawer' ? 'drawer' : '']
  const style = { '--pv': color } as CSSProperties
  return (
    <div
      className={classes.filter(Boolean).join(' ')}
      style={style}
      role="img"
      aria-label={`Образец: страница сайта с открытым чатом «${name}», ${VARIANT_TEXT[settings.variant]}, кнопка ${side} внизу`}
    >
      <div className="pv-stub" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="pv-win">
        <div className="pv-head">
          <span className="pv-ava">
            {takesBotIdentity(settings) ? <img src={bot.avatarUrl} alt="" /> : initialOf(name)}
          </span>
          <span>
            <span className="pv-name">{name}</span>
            <span className="pv-sub">на связи</span>
          </span>
        </div>
        <div className="pv-body">
          {greeting !== '' && <div className="pv-msg">{greeting}</div>}
        </div>
        <div className="pv-input">
          <span>Напишите сообщение…</span>
          <span>Отправить</span>
        </div>
      </div>
      <span className="pv-fab" />
    </div>
  )
}
