const MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]

function twoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function dayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** «сегодня, 14:05», «вчера, 17:48», «29 ноября, 18:22», «3 марта 2025, 09:40» — по часам браузера */
export function contactTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000)
  if (days === 0) {
    return `сегодня, ${time}`
  }
  if (days === 1) {
    return `вчера, ${time}`
  }
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${String(date.getFullYear())}`
  return `${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''}${year}, ${time}`
}

/** Страница сайта без домена: «/kuhni/na-zakaz»; не адрес — как есть */
export function sourcePage(sourceUrl: string): string {
  try {
    const url = new URL(sourceUrl)
    return `${url.pathname}${url.search}`
  } catch {
    return sourceUrl
  }
}

/** Адрес для ссылки tel: — только цифры и плюс */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`
}
