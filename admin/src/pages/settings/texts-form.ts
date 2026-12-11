import type { ProjectText } from '../../api/texts'
import { CALLBACK_TEXT_MAX_LENGTH } from '../../api/texts'
import { SERVICE_TEXT_MAX_LENGTH } from '../../api/service-settings'
import { AUTO_PLACEHOLDERS, OWNER_PLACEHOLDERS, PLACEHOLDER_NAMES, TEXT_GROUPS, unknownPlaceholders } from '../service/service-texts'
import { plural } from '../service/format'

/**
 * Логика вкладки «Тексты»: что не так с текстом, что отправлять на сервер и как
 * разложить тексты по группам. Правила текста те же, что на сервере
 * (visitor-texts.service, project-texts.service).
 */

/** Приветствие чата на сайте: правится на вкладке «Виджет», на этой вкладке его нет */
export const WIDGET_GREETING_KEY = 'webOnboarding.welcome'

/** Ключи ответов на кнопки в личке: у Telegram для них свой предел длины */
const CALLBACK_KEY_PREFIX = 'callbacks.'

/** Сколько знаков после незакрытой скобки показывать в сообщении об ошибке */
const BRACE_SHOWN = 30

const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g

/** Что не так с текстом; сервер находит то же */
export type TextProblem =
  /** Подстановки не из списка: бот уберёт их из текста */
  | { kind: 'unknown_placeholders'; names: string[] }
  /** Открывающая скобка без закрывающей; fragment — как она выглядит в тексте */
  | { kind: 'unclosed_brace'; fragment: string }
  /** Кроме подстановок в тексте ничего нет */
  | { kind: 'placeholders_only' }
  /** Длиннее предела limit — для ответа на кнопку это предел Telegram */
  | { kind: 'too_long'; limit: number }

/** Все подстановки списком: что подставится и откуда берётся; менять их здесь нельзя */
export const TEXT_PLACEHOLDERS: readonly Pick<(typeof AUTO_PLACEHOLDERS)[number], 'name' | 'what' | 'source'>[] = [
  ...AUTO_PLACEHOLDERS,
  ...OWNER_PLACEHOLDERS,
]

/** Подписи полей текстов — из списка подписей экрана текстов сервиса */
const LABELS = new Map(TEXT_GROUPS.flatMap((group) => group.items.map((item) => [item.key, item] as const)))

/**
 * Подписи, которые на этой вкладке другие: группы здесь не такие, как на экране
 * текстов сервиса, и подпись без соседних полей ничего не говорит.
 */
const OWN_LABELS: Record<string, string> = {
  'onboarding.ticketCreated': 'Обращение создано в Telegram',
  'webOnboarding.ticketCreated': 'Обращение создано на сайте',
  'webToTelegram.welcome': 'Приветствие после перехода с сайта',
  'webToTelegram.askPhone': 'Вопрос о телефоне после перехода в Telegram',
  'phone.updated': 'Новый номер записан',
}

/** Предел длины текста по ключу; сервер проверяет то же */
export function maxLengthOf(key: string): number {
  return key.startsWith(CALLBACK_KEY_PREFIX) ? CALLBACK_TEXT_MAX_LENGTH : SERVICE_TEXT_MAX_LENGTH
}

/** Закрытые подстановки убрать, оставив места; где остался «{» — скобка без пары */
function unclosedBrace(text: string): string | null {
  const braces = text.replace(PLACEHOLDER_PATTERN, (match) => ' '.repeat(match.length))
  const at = braces.indexOf('{')
  if (at === -1) {
    return null
  }
  const tail = text.slice(at).split('\n')[0] ?? ''
  return tail.length > BRACE_SHOWN ? `${tail.slice(0, BRACE_SHOWN)}…` : tail
}

/** Первая проблема текста — в том же порядке, как их перечисляет сервер; null — текст годен */
export function findProblem(key: string, text: string): TextProblem | null {
  const names = unknownPlaceholders(text)
  if (names.length > 0) {
    return { kind: 'unknown_placeholders', names }
  }
  const fragment = unclosedBrace(text)
  if (fragment !== null) {
    return { kind: 'unclosed_brace', fragment }
  }
  if (text.replace(PLACEHOLDER_PATTERN, '').trim() === '') {
    return { kind: 'placeholders_only' }
  }
  const limit = maxLengthOf(key)
  return text.length > limit ? { kind: 'too_long', limit } : null
}

/** Текст под ошибкой поля: что не так, что сделает бот, что сделать */
export function problemLines(problem: TextProblem): string[] {
  if (problem.kind === 'unknown_placeholders') {
    const many = problem.names.length > 1
    const list = problem.names.map((name) => `{${name}}`).join(', ')
    const allowed = PLACEHOLDER_NAMES.map((name) => `{${name}}`).join(', ')
    return [
      many
        ? `В тексте есть подстановки ${list} — таких мы не знаем.`
        : `В тексте есть подстановка ${list} — такой мы не знаем.`,
      many
        ? 'Бот не знает, чем их заменить, и уберёт из текста.'
        : 'Бот не знает, чем её заменить, и уберёт из текста.',
      `Что сделать: замените на одну из списка — ${allowed} — или уберите совсем.`,
    ]
  }
  if (problem.kind === 'unclosed_brace') {
    return [
      `В тексте не закрыта фигурная скобка — «${problem.fragment}».`,
      'Бот не поймёт это как подстановку, и посетитель увидит текст прямо так.',
      'Что сделать: закройте скобку — например, {name} — или уберите её совсем.',
    ]
  }
  if (problem.kind === 'placeholders_only') {
    return [
      'Текст состоит из одних подстановок в фигурных скобках.',
      'Когда подставлять нечего, текст окажется пустым — и посетитель получит текст по умолчанию.',
      'Что сделать: добавьте своих слов — например, «Здравствуйте, {name}!».',
    ]
  }
  return [
    `Ответ на кнопку — не длиннее ${String(problem.limit)} знаков.`,
    'Telegram показывает его всплывающей подсказкой и лишнее обрезает.',
    'Что сделать: сократите текст.',
  ]
}

/** Свой текст проекта в поле: пусто, если поле пустое или в нём текст по умолчанию */
export function ownText(value: string, defaultText: string): string {
  const text = value.trim()
  return text === '' || text === defaultText.trim() ? '' : text
}

/** Что отправить на сервер: изменённые ключи; пустая строка — убрать свой текст */
export function changesOf(draft: Record<string, string>, texts: ProjectText[]): Record<string, string> {
  const changes: Record<string, string> = {}
  for (const text of texts) {
    const next = ownText(draft[text.key] ?? '', text.defaultText)
    // Сохранённый свой текст, совпавший с текстом по умолчанию, — как будто его нет
    const before = text.changed ? ownText(text.text, text.defaultText) : ''
    if (next !== before) {
      changes[text.key] = next
    }
  }
  return changes
}

export interface ProjectTextRow extends ProjectText {
  /** Как текст называется для человека; подписи нет — ключ */
  label: string
  /** Когда посетитель видит этот текст */
  hint: string
}

export interface ProjectTextGroup {
  title: string
  items: ProjectTextRow[]
}

/** Группы в порядке сервера, с подписями полей; приветствие сайта не показывается */
export function groupTexts(texts: ProjectText[]): ProjectTextGroup[] {
  const groups: ProjectTextGroup[] = []
  for (const text of texts) {
    if (text.key === WIDGET_GREETING_KEY) {
      continue
    }
    const label = LABELS.get(text.key)
    const group = groups.find((candidate) => candidate.title === text.group)
    const row: ProjectTextRow = {
      ...text,
      label: OWN_LABELS[text.key] ?? label?.label ?? text.key,
      hint: label?.hint ?? '',
    }
    if (group) {
      group.items.push(row)
    } else {
      groups.push({ title: text.group, items: [row] })
    }
  }
  return groups
}

/** Что не так с изменёнными текстами, по ключу; текст по умолчанию не проверяется */
export function problemsOf(texts: ProjectText[], draft: Record<string, string>): Record<string, TextProblem> {
  const problems: Record<string, TextProblem> = {}
  for (const text of texts) {
    const own = ownText(draft[text.key] ?? '', text.defaultText)
    const problem = own === '' ? null : findProblem(text.key, own)
    if (problem !== null) {
      problems[text.key] = problem
    }
  }
  return problems
}

/** Первое поле с ошибкой в порядке экрана; нет — сохранять можно */
export function blockedRow(
  groups: ProjectTextGroup[],
  problems: Record<string, TextProblem>,
): ProjectTextRow | undefined {
  return groups.flatMap((group) => group.items).find((row) => problems[row.key] !== undefined)
}

/** Под кнопкой «Сохранить»: какое поле не даёт сохранить */
export function blockedCaption(row: ProjectTextRow): string {
  return `Сохранить нельзя, пока в группе «${row.group}» не исправлен текст «${row.label}».`
}

/** Подпись у группы: сколько в ней текстов изменено */
export function changedCaption(count: number): string {
  const texts = plural(count, ['текст', 'текста', 'текстов'])
  return `${texts} ${isOneText(count) ? 'изменён' : 'изменены'}`
}

/** 1, 21, 31… — «изменён», но не 11 */
function isOneText(count: number): boolean {
  return count % 10 === 1 && count % 100 !== 11
}

/** Что сказать после сохранения: сколько текстов теперь свои */
export function savedSummary(count: number): string {
  if (count === 0) {
    return 'Своих текстов больше нет: посетители получают тексты по умолчанию.'
  }
  const one = isOneText(count)
  const changed = `${one ? 'Изменён' : 'Изменены'} ${plural(count, ['текст', 'текста', 'текстов'])}.`
  return `${changed} Посетители увидят ${one ? 'его' : 'их'} со следующего сообщения бота — уже отправленные сообщения не меняются.`
}
