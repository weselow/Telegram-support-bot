import type { SiteSettings } from '../../api/site-settings'
import type { SiteForm } from '../../api/wizard'

/**
 * Чистая логика вкладки «Сайт»: черновик формы, тексты ошибок, подписи доменов
 * и текст уведомления о сохранении.
 */

/** Больше доменов у одного проекта не бывает (SITE_DOMAINS_MAX на сервере) */
export const DOMAINS_MAX = 20

/** Самое длинное название проекта, в знаках (PROJECT_NAME_MAX_LENGTH на сервере) */
export const NAME_MAX_LENGTH = 100

export const NAME_ERROR =
  'Название — от 1 до 100 знаков, без служебных символов. Поправьте его и нажмите «Сохранить» ещё раз.'

const ADDRESS_RULE =
  'Чат открывается только на доменах из этого списка — с неточным адресом он на сайте не появится.'
const ADDRESS_FIX =
  'Что сделать: введите только домен, без «https://» и без страниц. Например: shop.mebel-dom.example.'

/** То же сообщение, что у проверки на клиенте, — для отказа сервера INVALID_DOMAIN */
export const SERVER_INVALID_DOMAIN_LINES = [
  'Один из адресов в списке не похож на адрес сайта.',
  ADDRESS_RULE,
  ADDRESS_FIX,
] as const

const NEVER_OPENED = 'виджет здесь ещё не открывали'
const JUST_NOW = 'только что'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** Черновик формы: название и домены, как они идут в запрос */
export interface SiteDraft {
  name: string
  domains: string[]
}

export function draftOf(settings: Pick<SiteSettings, 'name' | 'domains'>): SiteDraft {
  return { name: settings.name, domains: settings.domains.map((entry) => entry.domain) }
}

export function isSameDraft(a: SiteDraft, b: SiteDraft): boolean {
  return (
    a.name === b.name &&
    a.domains.length === b.domains.length &&
    a.domains.every((domain, at) => domain === b.domains[at])
  )
}

/** Черновик без ошибок — в тело запроса */
export function siteFormOf(draft: SiteDraft): SiteForm {
  return { name: draft.name.trim(), domains: draft.domains }
}

/** Текст ошибки у поля названия; null — название годится */
export function nameProblem(name: string): string | null {
  // Знак — кодовая точка Юникода, как считает сервер
  const length = Array.from(name.trim()).length
  return length === 0 || length > NAME_MAX_LENGTH ? NAME_ERROR : null
}

/**
 * Имя узла из введённого адреса: без схемы, пути, запроса и порта — так адрес
 * выглядит в списке доменов. Сервер приводит его к тому же виду, когда сохраняет.
 */
export function siteHostOf(entry: string): string {
  const withoutScheme = entry.trim().replace(/^[a-z]+:\/\//i, '')
  return withoutScheme.split(/[/?#]/)[0]?.split(':')[0] ?? ''
}

/** Чем введённое отличается от адреса сайта: перечисление через «и»; '' — не назвать */
function addressProblem(entry: string): string {
  const problems: string[] = []
  if (/\s/.test(entry)) problems.push('пробел')
  if (entry.replace(/^[a-z]+:\/\//i, '').includes('/')) problems.push('путь к странице')
  return problems.join(' и ')
}

/** Три строки ошибки у поля добавления: что не так, почему это важно, что сделать */
export function addressErrorLines(entry: string): string[] {
  const problem = addressProblem(entry)
  return [
    `«${entry.trim()}» не похоже на адрес сайта${problem ? `: в нём ${problem}` : ''}.`,
    ADDRESS_RULE,
    ADDRESS_FIX,
  ]
}

/** Строка вставки: адрес скрипта и ключ проекта — та же, что на шаге «Код на сайт» */
export function snippetLine(settings: Pick<SiteSettings, 'scriptUrl' | 'publicKey'>): string {
  return `<script src="${settings.scriptUrl}" data-key="${settings.publicKey}" async></script>`
}

/** «2 мин», «1 ч 5 мин», «1 дн 2 ч»: сколько прошло; меньше минуты — «только что» */
function agoText(ms: number): string {
  if (ms < MINUTE_MS) {
    return JUST_NOW
  }
  if (ms < HOUR_MS) {
    return `${String(Math.floor(ms / MINUTE_MS))} мин`
  }
  const hours = Math.floor(ms / HOUR_MS)
  if (hours < 24) {
    const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS)
    return minutes === 0 ? `${String(hours)} ч` : `${String(hours)} ч ${String(minutes)} мин`
  }
  const days = Math.floor(hours / 24)
  const rest = hours % 24
  return rest === 0 ? `${String(days)} дн` : `${String(days)} дн ${String(rest)} ч`
}

/** Сколько прошло от отметки до now; null — отметка не читается */
function elapsedMs(lastSeenAt: string, now: Date): number | null {
  const ms = now.getTime() - new Date(lastSeenAt).getTime()
  // Отметка из будущего — расхождение часов: считаем, что виджет на связи прямо сейчас
  return Number.isNaN(ms) ? null : Math.max(ms, 0)
}

/** Подпись домена в списке: на связи ли виджет и когда отмечался в последний раз */
export function domainSignalText(lastSeenAt: string | null, now: Date = new Date()): string {
  if (lastSeenAt === null) {
    return NEVER_OPENED
  }
  const ms = elapsedMs(lastSeenAt, now)
  if (ms === null) {
    return NEVER_OPENED
  }
  const ago = agoText(ms)
  return ago === JUST_NOW ? `виджет на связи, был ${ago}` : `виджет на связи, был ${ago} назад`
}

/**
 * Часть уведомления об изменении доменов; null — таких доменов нет.
 * what говорит, что происходит с чатом: one — домен один.
 */
function domainChange(
  changed: string[],
  verbs: readonly [string, string],
  what: (one: boolean) => string
): string | null {
  const [first] = changed
  if (first === undefined) {
    return null
  }
  const one = changed.length === 1
  const names = one ? `Домен ${first} ${verbs[0]}.` : `Домены ${changed.join(', ')} ${verbs[1]}.`
  return `${names} ${what(one)}`
}

/** Что изменилось после сохранения — текст уведомления «Сохранено» */
export function changeText(before: SiteDraft, after: SiteDraft): string {
  const added = after.domains.filter((domain) => !before.domains.includes(domain))
  const removed = before.domains.filter((domain) => !after.domains.includes(domain))
  // Название сравнивается обрезанным: пробелы по краям сервер убирает
  const renamed = before.name.trim() !== after.name.trim()
  const said = [
    renamed ? `Название проекта изменено: теперь «${after.name.trim()}».` : null,
    domainChange(added, ['добавлен', 'добавлены'], (one) => {
      const them = one ? 'нём' : 'них'
      return `Чат заработает на ${them} в течение минуты после того, как вы вставите туда код.`
    }),
    domainChange(removed, ['убран', 'убраны'], (one) => {
      const them = one ? 'нём' : 'них'
      return `Чат на ${them} перестанет открываться в течение минуты.`
    }),
  ].filter((part) => part !== null)
  return said.length === 0 ? 'Изменений нет.' : said.join(' ')
}
