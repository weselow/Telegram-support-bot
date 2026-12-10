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

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  )
}

/** Когда: «сегодня, 11:20», «вчера, 19:05», «29 ноября, 14:48», в другом году — с годом */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(date, now)) {
    return `сегодня, ${time}`
  }
  if (sameDay(date, yesterday)) {
    return `вчера, ${time}`
  }
  const day = `${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''}`
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${String(date.getFullYear())}`
  return `${day}${year}, ${time}`
}

/** Число со словом в нужной форме: plural(3, ['аккаунт', 'аккаунта', 'аккаунтов']) */
export function plural(count: number, forms: [one: string, few: string, many: string]): string {
  const tens = count % 100
  const units = count % 10
  const form =
    tens >= 11 && tens <= 14 ? forms[2] : units === 1 ? forms[0] : units >= 2 && units <= 4 ? forms[1] : forms[2]
  return `${String(count)} ${form}`
}

/** Как назвать человека в списке: @имя, иначе имя, иначе номер аккаунта */
export function personLabel(person: { id: number; tgUsername: string | null; name: string | null }): string {
  if (person.tgUsername) {
    return `@${person.tgUsername}`
  }
  return person.name ?? `Аккаунт №${String(person.id)}`
}
