import type { WidgetSettings } from '../../api/widget-settings'

export const OPERATOR_NAME_MAX = 40
export const GREETING_MAX = 500

/** Цвет виджета, когда своего нет: как на сайтах до настроек */
export const STANDARD_COLOR = '#0066cc'

/** Образцы цвета шапки и кнопки */
export const SWATCHES = [
  { color: STANDARD_COLOR, name: 'синий, как раньше' },
  { color: '#1e3a8a', name: 'тёмно-синий' },
  { color: '#0f766e', name: 'зелёный' },
  { color: '#b45309', name: 'янтарный' },
  { color: '#9d174d', name: 'малиновый' },
  { color: '#374151', name: 'графитовый' },
] as const

const COLOR_PATTERN = /^#[0-9a-f]{6}$/i

export interface FormErrors {
  operatorName?: string
  color?: string
  greeting?: string
}

export function isColor(value: string): boolean {
  return COLOR_PATTERN.test(value.trim())
}

/** Те же правила, что у сервера; ключа нет — поле в порядке */
export function validateWidgetSettings(settings: WidgetSettings): FormErrors {
  const errors: FormErrors = {}
  const name = settings.operatorName.trim()
  if (!settings.useBotIdentity && name === '') {
    errors.operatorName = 'Напишите имя или включите «Брать имя и картинку у бота».'
  } else if (name.length > OPERATOR_NAME_MAX) {
    errors.operatorName = `Не длиннее ${String(OPERATOR_NAME_MAX)} знаков.`
  }
  if (!isColor(settings.color)) {
    errors.color = 'Код цвета — решётка и шесть знаков, например #0f766e.'
  }
  if (settings.greeting.trim().length > GREETING_MAX) {
    errors.greeting = `Не длиннее ${String(GREETING_MAX)} знаков.`
  }
  return errors
}

export function hasErrors(errors: FormErrors): boolean {
  return Object.keys(errors).length > 0
}

/** Как настройки уйдут на сервер: без пробелов по краям, цвет строчными */
export function cleanSettings(settings: WidgetSettings): WidgetSettings {
  return {
    ...settings,
    operatorName: settings.operatorName.trim(),
    color: settings.color.trim().toLowerCase(),
    greeting: settings.greeting.trim(),
  }
}

export function isSameSettings(a: WidgetSettings, b: WidgetSettings): boolean {
  const left = cleanSettings(a)
  const right = cleanSettings(b)
  return (Object.keys(left) as (keyof WidgetSettings)[]).every((key) => left[key] === right[key])
}

/** Имя и картинка у бота: так включено, или своё имя пустое (как решает сервер) */
export function takesBotIdentity(settings: WidgetSettings): boolean {
  return settings.useBotIdentity || settings.operatorName.trim() === ''
}

/** Имя в шапке чата: у бота или своё */
export function shownName(settings: WidgetSettings, botName: string): string {
  return takesBotIdentity(settings) ? botName : settings.operatorName.trim()
}

/** Первая буква имени заглавной — вместо картинки */
export function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase()
}
