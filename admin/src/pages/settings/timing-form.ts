import type { SeniorCandidate, TimingSettings } from '../../api/timing'

/** Те же пределы, что проверяет сервер (src/services/timing-settings.service.ts) */
export const MAX_REMINDER_MINUTES = 7 * 24 * 60
export const MAX_AUTOCLOSE_DAYS = 365

/** Черновик формы: числа — как их набрал человек */
export interface TimingDraft {
  first: string
  second: string
  escalation: string
  autoclose: string
  timezone: string
  /** Telegram-номер старшего; '' — не выбран */
  senior: string
}

export type TimingErrors = Partial<Record<'first' | 'second' | 'escalation' | 'autoclose', string[]>>

/** Города часовых поясов России; другой сохранённый пояс показывается отдельной строкой */
export const TIMEZONES: readonly { value: string; label: string }[] = [
  { value: 'Europe/Kaliningrad', label: 'Калининград (UTC+2)' },
  { value: 'Europe/Moscow', label: 'Москва (UTC+3)' },
  { value: 'Europe/Samara', label: 'Самара (UTC+4)' },
  { value: 'Europe/Saratov', label: 'Саратов (UTC+4)' },
  { value: 'Asia/Yekaterinburg', label: 'Екатеринбург (UTC+5)' },
  { value: 'Asia/Omsk', label: 'Омск (UTC+6)' },
  { value: 'Asia/Krasnoyarsk', label: 'Красноярск (UTC+7)' },
  { value: 'Asia/Irkutsk', label: 'Иркутск (UTC+8)' },
  { value: 'Asia/Yakutsk', label: 'Якутск (UTC+9)' },
  { value: 'Asia/Vladivostok', label: 'Владивосток (UTC+10)' },
  { value: 'Asia/Magadan', label: 'Магадан (UTC+11)' },
  { value: 'Asia/Kamchatka', label: 'Петропавловск-Камчатский (UTC+12)' },
]

export function draftOf(settings: TimingSettings): TimingDraft {
  return {
    first: String(settings.firstReminderMinutes),
    second: String(settings.secondReminderMinutes),
    escalation: String(settings.escalationMinutes),
    autoclose: String(settings.autocloseDays),
    timezone: settings.timezone,
    senior: settings.escalationTgUserId ?? '',
  }
}

export function isSameDraft(a: TimingDraft, b: TimingDraft): boolean {
  return (Object.keys(a) as (keyof TimingDraft)[]).every((key) => a[key] === b[key])
}

/** Целое число от 1 до max; иначе null */
function wholeOf(value: string, max: number): number | null {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const number = Number(trimmed)
  return number >= 1 && number <= max ? number : null
}

/** Склонение: 1 минута, 2 минуты, 5 минут */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const tens = n % 100
  const ones = n % 10
  if (tens >= 11 && tens <= 14) {
    return forms[2]
  }
  if (ones === 1) {
    return forms[0]
  }
  return ones >= 2 && ones <= 4 ? forms[1] : forms[2]
}

export function minutesText(n: number): string {
  return `${String(n)} ${plural(n, ['минута', 'минуты', 'минут'])}`
}

function hoursText(n: number): string {
  return `${String(n)} ${plural(n, ['час', 'часа', 'часов'])}`
}

/** «— это 2 часа» у срока старшему; меньше часа — пусто */
export function inHours(minutes: number): string {
  if (minutes < 60) {
    return ''
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `это ${hoursText(hours)}` : `это ${hoursText(hours)} ${minutesText(rest)}`
}

/** Короткая подпись точки на шкале: «10 мин», «2 ч», «1 ч 30 мин» */
export function shortTime(minutes: number): string {
  if (minutes < 60) {
    return `${String(minutes)} мин`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${String(hours)} ч` : `${String(hours)} ч ${String(rest)} мин`
}

function orderError(
  what: string,
  value: number,
  before: string,
  beforeValue: number,
  fix: string,
): string[] {
  const where = value === beforeValue ? `совпадает с` : 'стоит раньше'
  return [
    `${what} (${minutesText(value)}) ${where} ${before} (${minutesText(beforeValue)}).`,
    'В таком порядке сотрудники получат напоминания вперемешку и не поймут, сколько посетитель ждёт на самом деле.',
    `Что сделать: ${fix}`,
  ]
}

/** Ошибки полей: число вне пределов и порядок сроков (первое < второе < старшему) */
export function validateTiming(draft: TimingDraft): TimingErrors {
  const errors: TimingErrors = {}
  const range = `Укажите целое число минут от 1 до ${String(MAX_REMINDER_MINUTES)} (неделя).`
  const first = wholeOf(draft.first, MAX_REMINDER_MINUTES)
  const second = wholeOf(draft.second, MAX_REMINDER_MINUTES)
  const escalation = wholeOf(draft.escalation, MAX_REMINDER_MINUTES)
  if (first === null) errors.first = [range]
  if (second === null) errors.second = [range]
  if (escalation === null) errors.escalation = [range]
  if (wholeOf(draft.autoclose, MAX_AUTOCLOSE_DAYS) === null) {
    errors.autoclose = [`Укажите целое число дней от 1 до ${String(MAX_AUTOCLOSE_DAYS)}.`]
  }
  if (first !== null && second !== null && second <= first) {
    errors.second = orderError(
      'Второе напоминание',
      second,
      first === second ? 'первым' : 'первого',
      first,
      `укажите здесь больше ${minutesText(first)} или уменьшите срок первого напоминания.`,
    )
  } else if (second !== null && escalation !== null && escalation <= second) {
    errors.escalation = orderError(
      'Сообщение старшему',
      escalation,
      second === escalation ? 'вторым напоминанием' : 'второго напоминания',
      second,
      `укажите здесь больше ${minutesText(second)} или уменьшите срок второго напоминания.`,
    )
  }
  return errors
}

export function hasErrors(errors: TimingErrors): boolean {
  return Object.keys(errors).length > 0
}

/** Есть ли ошибка порядка сроков — тогда «Сохранить» выключена, как в макете */
export function hasOrderError(errors: TimingErrors): boolean {
  return [errors.second, errors.escalation].some((lines) => lines !== undefined && lines.length > 1)
}

/** Черновик без ошибок — в тело запроса */
export function settingsOf(draft: TimingDraft): TimingSettings {
  return {
    firstReminderMinutes: Number(draft.first.trim()),
    secondReminderMinutes: Number(draft.second.trim()),
    escalationMinutes: Number(draft.escalation.trim()),
    autocloseDays: Number(draft.autoclose.trim()),
    timezone: draft.timezone,
    escalationTgUserId: draft.senior === '' ? null : draft.senior,
  }
}

/** Строка выбора старшего: «Ольга (@olga)», с пометками */
export function seniorLabel(senior: SeniorCandidate): string {
  const name = senior.name ?? `Номер ${senior.tgUserId}`
  const parts = [senior.username ? `${name} (@${senior.username})` : name]
  if (senior.isOwner) parts.push('вы')
  if (!senior.inGroup && !senior.isOwner) parts.push('уже не администратор группы')
  if (senior.canMessage === false) parts.push('ещё не открыл(а) бота')
  return parts.join(' — ')
}

/** «Сейчас у вас 15:20, 1 декабря» в выбранном поясе */
export function nowIn(timezone: string, now: Date = new Date()): string {
  try {
    const time = new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(now)
    const day = new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, day: 'numeric', month: 'long' }).format(now)
    return `Сейчас у вас ${time}, ${day}.`
  } catch {
    return ''
  }
}
