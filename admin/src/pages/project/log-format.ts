import type { LogItem, LogKind, LogPeriod, LogSeverity } from '../../api/logs'
import { plural } from '../service/format'
import { TIMEZONES } from '../settings/timing-form'
import type { Mark } from './ticket-format'

/** Отбор по важности: пустое значение — любая важность */
export const SEVERITY_CHIPS: readonly { value: LogSeverity | ''; label: string }[] = [
  { value: '', label: 'Все' },
  { value: 'ERROR', label: 'Ошибки' },
  { value: 'WARNING', label: 'Предупреждения' },
  { value: 'INFO', label: 'События' },
]

export const SEVERITY_MARKS: Record<LogSeverity, Mark> = {
  INFO: { label: 'Событие', dot: 'info' },
  WARNING: { label: 'Предупреждение', dot: 'wait' },
  ERROR: { label: 'Ошибка', dot: 'bad' },
}

export const KIND_LABELS: Record<LogKind, string> = {
  BOT: 'Бот',
  GROUP: 'Группа',
  WIDGET: 'Виджет',
  DELIVERY: 'Доставка',
  SETTINGS: 'Настройки',
}

export function isKind(value: string): value is LogKind {
  return Object.hasOwn(KIND_LABELS, value)
}

export const PERIODS: readonly { value: LogPeriod; label: string }[] = [
  { value: '30d', label: 'За 30 дней' },
  { value: '7d', label: 'За 7 дней' },
  { value: 'today', label: 'Сегодня' },
]

export function isPeriod(value: string): value is LogPeriod {
  return PERIODS.some((option) => option.value === value)
}

/** Куда идти по записи: подпись ссылки и адрес внутри проекта */
export interface LogLink {
  label: string
  /** Адрес после /projects/<номер>/ */
  path: string
}

/** Пояснение к ошибке — раскрывается под записью; коды — те, что пишет сервис событий проекта */
export interface LogHint {
  why: string
  /** Что сделать; в конце предложения — ссылка на экран, где это делается */
  todo: string
  screen: LogLink
}

export const ERROR_HINTS: Record<string, LogHint> = {
  TOKEN_REVOKED: {
    why: 'Без действующего токена бот не получает и не отправляет сообщения — чат на сайте молчит.',
    todo: 'Получите у @BotFather новый токен бота и вставьте его на шаге подключения',
    screen: { label: '«Бот»', path: 'setup/bot' },
  },
  GROUP_ACCESS_LOST: {
    why: 'Бот не может завести тему для нового посетителя и переслать сообщение. Сотрудники не видят обращений, посетители ждут ответа.',
    todo: 'Если группа на месте — верните боту права администратора. Если группу удалили — заведите новую. Потом проверьте связь на шаге',
    screen: { label: '«Группа»', path: 'setup/group' },
  },
  DELIVERY_FAILED: {
    why: 'Сотрудники не увидели сообщение посетителя — или посетитель не получил ответ. Сообщение сохранено и не потеряется.',
    todo: 'Проверьте, что бот запущен и остаётся администратором группы поддержки. Не дошедшее сообщение можно отправить снова в разделе',
    screen: { label: '«Обращения»', path: 'tickets' },
  },
}

/** Ссылка или короткая подпись в строке предупреждения и события; у ссылки есть path */
export const ROW_NOTES: Record<string, { text: string; path?: string }> = {
  RATE_LIMITED: { text: 'делать ничего не нужно' },
  WIDGET_FOREIGN_ORIGIN: { text: 'добавить домен', path: 'settings/site' },
  TIMING_SETTINGS_CHANGED: { text: 'открыть сроки', path: 'settings/timing' },
  TIMING_SETTINGS_RESET: { text: 'открыть сроки', path: 'settings/timing' },
  WIDGET_SETTINGS_CHANGED: { text: 'открыть настройки виджета', path: 'settings/widget' },
  SITE_SETTINGS_CHANGED: { text: 'открыть настройки сайта', path: 'settings/site' },
}

/** «3 раза», «21 раз»; один раз — пусто */
export function repeatsText(repeatCount: number): string {
  if (repeatCount <= 1) {
    return ''
  }
  return plural(repeatCount, ['раз', 'раза', 'раз'])
}

/** «за 30 дней», «за 7 дней», «за сегодня» */
function periodPhrase(period: LogPeriod): string {
  if (period === 'today') {
    return 'за сегодня'
  }
  return period === '7d' ? 'за 7 дней' : 'за 30 дней'
}

/** «Найдено 4 ошибки за 30 дней.» — подпись над списком, когда отобраны только ошибки */
export function errorsCaption(count: number, period: LogPeriod): string {
  const found = count === 1 ? 'Найдена' : 'Найдено'
  return `${found} ${plural(count, ['ошибка', 'ошибки', 'ошибок'])} ${periodPhrase(period)}.`
}

/** «За 30 дней ошибок не было», «Сегодня ошибок не было» — заголовок сообщения над журналом без ошибок */
export function noErrorsTitle(period: LogPeriod): string {
  const start = period === 'today' ? 'Сегодня' : `За ${period === '7d' ? '7' : '30'} дней`
  return `${start} ошибок не было`
}

/** «Саратов (UTC+4)» — как на вкладке «Сроки»; незнакомый пояс — его имя */
export function zoneLabel(timezone: string): string {
  return TIMEZONES.find((zone) => zone.value === timezone)?.label ?? timezone
}

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
]

interface ZoneDate {
  year: number
  month: number
  day: number
  /** «14:07» */
  clock: string
}

/** Один готовый преобразователь на пояс: создавать его дорого */
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timezone: string): Intl.DateTimeFormat {
  let instance = formatters.get(timezone)
  if (instance === undefined) {
    instance = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(timezone, instance)
  }
  return instance
}

/** Какой день и сколько часов показывает пояс timezone в момент date */
function zoneDate(date: Date, timezone: string): ZoneDate {
  const parts = formatter(timezone).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPart['type']): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  return {
    year: Number(value('year')),
    month: Number(value('month')),
    day: Number(value('day')),
    clock: `${value('hour')}:${value('minute')}`,
  }
}

const MS_PER_DAY = 86_400_000

/** Порядковый номер дня: разница двух номеров — сколько времени между днями */
function dayNumber(date: ZoneDate): number {
  return Date.UTC(date.year, date.month - 1, date.day)
}

/** «Сегодня, 1 декабря», «Вчера, 30 ноября», «28 ноября»; в другом году — с годом */
function dayTitle(date: ZoneDate, today: ZoneDate): string {
  const month = MONTHS[date.month - 1] ?? ''
  const ago = dayNumber(today) - dayNumber(date)
  if (ago === 0) {
    return `Сегодня, ${String(date.day)} ${month}`
  }
  if (ago === MS_PER_DAY) {
    return `Вчера, ${String(date.day)} ${month}`
  }
  const year = date.year === today.year ? '' : ` ${String(date.year)}`
  return `${String(date.day)} ${month}${year}`
}

/** Записи одного дня пояса проекта */
export interface DayGroup {
  title: string
  /** clock — время записи «14:07» по поясу проекта */
  items: { item: LogItem; clock: string }[]
}

/** Записи, идущие свежими сверху, разложенные по дням пояса проекта */
export function groupByDay(items: LogItem[], timezone: string, now: Date = new Date()): DayGroup[] {
  const today = zoneDate(now, timezone)
  const groups: { number: number; group: DayGroup }[] = []
  for (const item of items) {
    const date = zoneDate(new Date(item.lastOccurredAt), timezone)
    const number = dayNumber(date)
    if (groups.at(-1)?.number !== number) {
      groups.push({ number, group: { title: dayTitle(date, today), items: [] } })
    }
    groups.at(-1)?.group.items.push({ item, clock: date.clock })
  }
  return groups.map((entry) => entry.group)
}
