import type { ServiceText } from '../../api/service-settings'
import { plural } from './format'

/** Подстановка в списке на экране: что подставится и откуда */
export interface Placeholder {
  name: string
  what: string
  source: string
  example: string
}

/** Подстановки, которые бот заполняет сам */
export const AUTO_PLACEHOLDERS: Placeholder[] = [
  { name: 'name', what: 'Имя посетителя', source: 'из Telegram или из чата на сайте', example: 'Анна' },
  { name: 'site', what: 'Название проекта', source: 'из настроек проекта', example: 'Мебель Дом' },
  {
    name: 'phone',
    what: 'Телефон, который оставил посетитель',
    source: 'из обращения',
    example: '+7 917 000-00-42',
  },
  { name: 'days', what: 'Срок автозакрытия в днях', source: 'из настроек проекта, вкладка «Сроки»', example: '7' },
]

/** Все известные подстановки: четыре сами и две от владельца сервиса; сервер проверяет то же */
export const PLACEHOLDER_NAMES: readonly string[] = [...AUTO_PLACEHOLDERS.map((item) => item.name), 'service', 'help']

/** Две подстановки, значения которым задаёт владелец сервиса: проект ими пользуется, но не меняет */
export const OWNER_PLACEHOLDERS: readonly Pick<Placeholder, 'name' | 'what' | 'source'>[] = [
  { name: 'service', what: 'Название сервиса', source: 'задаёт владелец сервиса' },
  { name: 'help', what: 'Куда писать о неполадках сервиса', source: 'задаёт владелец сервиса' },
]

const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g

/** Подстановки в тексте, которых нет в списке; пусто — текст годен */
export function unknownPlaceholders(text: string): string[] {
  const names = Array.from(text.matchAll(PLACEHOLDER_PATTERN), (match) => match[0].slice(1, -1))
  return [...new Set(names.filter((name) => !PLACEHOLDER_NAMES.includes(name)))]
}

interface TextLabel {
  key: string
  label: string
  hint: string
}

export interface TextGroup {
  title: string
  items: TextLabel[]
}

/** Тексты для посетителя по смыслу: группа, подпись поля и когда посетитель его видит */
export const TEXT_GROUPS: TextGroup[] = [
  {
    title: 'Приветствие',
    items: [
      { key: 'webOnboarding.welcome', label: 'На сайте', hint: 'Посетитель впервые открывает чат на сайте. Своё приветствие в настройках виджета проекта главнее.' },
      { key: 'welcome', label: 'В Telegram', hint: 'Посетитель впервые пишет боту или нажимает «Начать».' },
      { key: 'webToTelegram.welcome', label: 'Переход с сайта в Telegram', hint: 'Посетитель перешёл из чата на сайте в Telegram и нажал «Начать».' },
    ],
  },
  {
    title: 'Обращение принято',
    items: [
      { key: 'webOnboarding.ticketCreated', label: 'На сайте', hint: 'Посетитель отправил первое сообщение в чате на сайте.' },
      { key: 'onboarding.ticketCreated', label: 'В Telegram', hint: 'Посетитель отправил первое сообщение боту.' },
      { key: 'ticketCreated', label: 'Обращение принято в работу', hint: 'Подробное подтверждение, что обращение создано.' },
    ],
  },
  {
    title: 'Просьба оставить телефон',
    items: [
      { key: 'webOnboarding.askPhone', label: 'Вопрос о телефоне на сайте', hint: 'Бот спрашивает это в чате на сайте после первого сообщения посетителя.' },
      { key: 'onboarding.askPhoneNew', label: 'Вопрос о телефоне в Telegram', hint: 'Бот спрашивает это после первого сообщения, если номера ещё нет.' },
      { key: 'webToTelegram.askPhone', label: 'Вопрос о телефоне после перехода', hint: 'Посетитель перешёл с сайта в Telegram.' },
      { key: 'onboarding.askPhoneExisting', label: 'Сохранённый номер актуален?', hint: 'Номер уже есть — бот просит его подтвердить.' },
      { key: 'onboarding.askPhoneChange', label: 'Просьба прислать новый номер', hint: 'Посетитель сказал, что номер сменился.' },
      { key: 'onboarding.keepOldPhoneHint', label: 'Подсказка: оставить прежний номер', hint: 'Посетитель нажал «Изменить»: под этим текстом бот показывает кнопку «Оставить старый».' },
      { key: 'onboarding.phoneSaved', label: 'Телефон сохранён', hint: 'Посетитель оставил номер.' },
      { key: 'onboarding.phoneSkipped', label: 'Без телефона', hint: 'Посетитель не стал оставлять номер.' },
      { key: 'onboarding.phoneConfirmed', label: 'Номер подтверждён', hint: 'Посетитель подтвердил сохранённый номер.' },
      { key: 'onboarding.phoneUpdated', label: 'Номер обновлён', hint: 'Посетитель прислал новый номер.' },
    ],
  },
  {
    title: 'Смена телефона по просьбе посетителя',
    items: [
      { key: 'phone.requestWithPhone', label: 'Номер уже есть', hint: 'Посетитель хочет сменить номер, а прежний у нас сохранён.' },
      { key: 'phone.requestWithoutPhone', label: 'Номера ещё нет', hint: 'Посетитель хочет оставить номер, а прежнего нет.' },
      { key: 'phone.sendContact', label: 'Просьба отправить контакт', hint: 'Над кнопкой отправки контакта в Telegram.' },
      { key: 'phone.wrongContact', label: 'Прислан чужой контакт', hint: 'Посетитель отправил не свой номер.' },
      { key: 'phone.noTicket', label: 'Обращения ещё нет', hint: 'Посетитель прислал номер раньше первого сообщения.' },
      { key: 'phone.alreadySaved', label: 'Номер уже сохранён', hint: 'Посетитель прислал тот же номер.' },
      { key: 'phone.updated', label: 'Номер обновлён', hint: 'Новый номер записан.' },
    ],
  },
  {
    title: 'Обращение закрыто',
    items: [{ key: 'autoclose.client', label: 'Закрыто автоматически', hint: 'Посетитель молчал дольше срока автозакрытия.' }],
  },
  {
    title: 'Если что-то пошло не так',
    items: [
      { key: 'deliveryFailed', label: 'Сообщение не доставлено', hint: 'Сообщение посетителя не дошло до сотрудников.' },
      { key: 'ticketCreateError', label: 'Обращение не создалось', hint: 'Сбой при создании обращения.' },
      { key: 'technicalError', label: 'Технический сбой', hint: 'Любой другой сбой на нашей стороне.' },
      { key: 'rateLimitError', label: 'Слишком много сообщений', hint: 'Посетитель пишет чаще, чем разрешено.' },
      { key: 'unsupportedMessageType', label: 'Такое сообщение не принимается', hint: 'Посетитель прислал то, что бот не пересылает: стикер, опрос и т. п.' },
      { key: 'startLink.siteInvalid', label: 'Устаревшая ссылка с сайта', hint: 'Посетитель открыл просроченную ссылку перехода в Telegram с сайта.' },
      { key: 'startLink.webChatInvalid', label: 'Устаревшая ссылка из чата на сайте', hint: 'Посетитель открыл просроченную ссылку из чата на сайте.' },
    ],
  },
  {
    title: 'Ответы на кнопки',
    items: [
      { key: 'callbacks.thanksClosed', label: 'Обращение закрыто', hint: 'Посетитель нажал «Закрыть обращение» — и обращение закрылось.' },
      {
        key: 'callbacks.alreadyClosed',
        label: 'Обращение уже закрыто',
        hint: 'Посетитель нажал «Закрыть обращение» по обращению, которое уже закрыто.',
      },
      {
        key: 'callbacks.closeError',
        label: 'Не удалось закрыть обращение',
        hint: 'Посетитель нажал «Закрыть обращение», а закрыть не получилось.',
      },
      {
        key: 'callbacks.ticketNotFound',
        label: 'Обращение не найдено',
        hint: 'Кнопка относится к обращению, которого у бота нет.',
      },
      {
        key: 'callbacks.notYourTicket',
        label: 'Это не ваше обращение',
        hint: 'Кнопку нажал не тот посетитель, чьё это обращение.',
      },
      { key: 'callbacks.phoneConfirmed', label: 'Телефон подтверждён', hint: 'Посетитель нажал «Телефон актуален».' },
      {
        key: 'callbacks.userNotFound',
        label: 'Посетитель не найден',
        hint: 'Кнопку нажал человек, о котором боту ничего не известно.',
      },
      {
        key: 'callbacks.unknownCommand',
        label: 'Неизвестная команда',
        hint: 'Посетитель нажал кнопку, которую бот не понимает.',
      },
    ],
  },
]

/** Строки экрана: группы с текстами с сервера; ключ без подписи — в «Другие тексты» */
export function groupTexts(texts: ServiceText[]): { title: string; items: (TextLabel & ServiceText)[] }[] {
  const byKey = new Map(texts.map((text) => [text.key, text]))
  const known = new Set(TEXT_GROUPS.flatMap((group) => group.items.map((item) => item.key)))
  const others = texts
    .filter((text) => !known.has(text.key))
    .map((text) => ({ key: text.key, label: text.key, hint: '' }))
  const groups = [...TEXT_GROUPS, { title: 'Другие тексты', items: others }]
  return groups
    .map((group) => ({
      title: group.title,
      items: group.items.flatMap((item) => {
        const text = byKey.get(item.key)
        return text ? [{ ...text, ...item }] : []
      }),
    }))
    .filter((group) => group.items.length > 0)
}

/** Подпись над полем: в скольких проектах свой текст */
export function customCaption(customProjects: number, projectCount: number): string {
  if (customProjects === 0) {
    return 'везде по умолчанию'
  }
  const one = customProjects % 10 === 1 && customProjects % 100 !== 11
  const of = one ? 'проекта' : 'проектов'
  return `свой текст у ${String(customProjects)} ${of} из ${String(projectCount)}`
}

/** «14 проектов» */
export function projectsText(count: number): string {
  return plural(count, ['проект', 'проекта', 'проектов'])
}
