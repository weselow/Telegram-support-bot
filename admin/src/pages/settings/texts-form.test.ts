import { describe, expect, it } from 'vitest'
import type { ProjectText } from '../../api/texts'
import { CALLBACK_TEXT_MAX_LENGTH } from '../../api/texts'
import { SERVICE_TEXT_MAX_LENGTH } from '../../api/service-settings'
import {
  blockedCaption,
  blockedRow,
  changedCaption,
  changesOf,
  findProblem,
  groupTexts,
  maxLengthOf,
  ownText,
  problemLines,
  problemsOf,
  savedSummary,
  TEXT_PLACEHOLDERS,
} from './texts-form'

function text(key: string, extra: Partial<ProjectText> = {}): ProjectText {
  return { key, group: 'Прочее', text: key, defaultText: key, changed: false, ...extra }
}

/** Все ключи вкладки в порядке сервера */
const ALL_KEYS = [
  'welcome',
  'onboarding.askPhoneNew',
  'onboarding.askPhoneExisting',
  'onboarding.askPhoneChange',
  'onboarding.keepOldPhoneHint',
  'onboarding.phoneSaved',
  'onboarding.phoneSkipped',
  'onboarding.phoneConfirmed',
  'onboarding.phoneUpdated',
  'phone.requestWithPhone',
  'phone.requestWithoutPhone',
  'phone.sendContact',
  'phone.wrongContact',
  'phone.noTicket',
  'phone.alreadySaved',
  'phone.updated',
  'onboarding.ticketCreated',
  'ticketCreated',
  'autoclose.client',
  'deliveryFailed',
  'rateLimitError',
  'technicalError',
  'unsupportedMessageType',
  'ticketCreateError',
  'callbacks.thanksClosed',
  'callbacks.alreadyClosed',
  'callbacks.closeError',
  'callbacks.ticketNotFound',
  'callbacks.notYourTicket',
  'callbacks.phoneConfirmed',
  'callbacks.userNotFound',
  'callbacks.unknownCommand',
  'webOnboarding.ticketCreated',
  'webOnboarding.askPhone',
  'webToTelegram.welcome',
  'webToTelegram.askPhone',
  'startLink.siteInvalid',
  'startLink.webChatInvalid',
]

describe('texts-form', () => {
  describe('findProblem', () => {
    it('should return nothing for a text that can be sent', () => {
      expect(findProblem('welcome', 'Здравствуйте, {name}! Это {site}.')).toBeNull()
    })

    it('should return an unknown placeholder with each of its names once', () => {
      expect(findProblem('welcome', 'Здравствуйте, {imya}! Ещё {imya} и {city}.')).toEqual({
        kind: 'unknown_placeholders',
        names: ['imya', 'city'],
      })
    })

    it('should return an unclosed brace and show where it starts', () => {
      expect(findProblem('welcome', 'Здравствуйте, {name')).toEqual({
        kind: 'unclosed_brace',
        fragment: '{name',
      })
      expect(findProblem('welcome', '{name}: смотрите {тут')).toEqual({
        kind: 'unclosed_brace',
        fragment: '{тут',
      })
    })

    it('should cut a long tail after an unclosed brace', () => {
      const tail = '{очень длинный текст без закрывающей скобки в конце'

      expect(findProblem('welcome', tail)).toEqual({
        kind: 'unclosed_brace',
        fragment: `${tail.slice(0, 30)}…`,
      })
    })

    it('should not count a closing brace without an opening one', () => {
      expect(findProblem('welcome', 'Скобка } и {name}')).toBeNull()
    })

    it.each(['{name}', '  {name}  ', '{name} {phone}'])('should return placeholders only for %j', (value) => {
      expect(findProblem('welcome', value)).toEqual({ kind: 'placeholders_only' })
    })

    it('should return too long for an answer to a button over the limit', () => {
      const long = 'а'.repeat(CALLBACK_TEXT_MAX_LENGTH + 1)

      expect(findProblem('callbacks.thanksClosed', long)).toEqual({
        kind: 'too_long',
        limit: CALLBACK_TEXT_MAX_LENGTH,
      })
      expect(findProblem('callbacks.thanksClosed', 'а'.repeat(CALLBACK_TEXT_MAX_LENGTH))).toBeNull()
    })

    it('should not hold other texts to the limit of an answer to a button', () => {
      const long = 'а'.repeat(CALLBACK_TEXT_MAX_LENGTH + 1)

      expect(findProblem('welcome', long)).toBeNull()
    })

    it('should return the first problem in the order of the server', () => {
      expect(findProblem('callbacks.thanksClosed', '{imya} {name')).toEqual({
        kind: 'unknown_placeholders',
        names: ['imya'],
      })
    })
  })

  describe('problemLines', () => {
    it('should explain an unknown placeholder', () => {
      expect(problemLines({ kind: 'unknown_placeholders', names: ['imya'] })).toEqual([
        'В тексте есть подстановка {imya} — такой мы не знаем.',
        'Бот не знает, чем её заменить, и уберёт из текста.',
        'Что сделать: замените на одну из списка — {name}, {site}, {phone}, {days}, {service}, {help} — или уберите совсем.',
      ])
    })

    it('should explain several unknown placeholders', () => {
      const lines = problemLines({ kind: 'unknown_placeholders', names: ['imya', 'city'] })

      expect(lines[0]).toBe('В тексте есть подстановки {imya}, {city} — таких мы не знаем.')
      expect(lines[1]).toBe('Бот не знает, чем их заменить, и уберёт из текста.')
    })

    it('should explain an unclosed brace and show it', () => {
      expect(problemLines({ kind: 'unclosed_brace', fragment: '{имя' })).toEqual([
        'В тексте не закрыта фигурная скобка — «{имя».',
        'Бот не поймёт это как подстановку, и посетитель увидит текст прямо так.',
        'Что сделать: закройте скобку — например, {name} — или уберите её совсем.',
      ])
    })

    it('should explain a text of placeholders only', () => {
      expect(problemLines({ kind: 'placeholders_only' })).toEqual([
        'Текст состоит из одних подстановок в фигурных скобках.',
        'Когда подставлять нечего, текст окажется пустым — и посетитель получит текст по умолчанию.',
        'Что сделать: добавьте своих слов — например, «Здравствуйте, {name}!».',
      ])
    })

    it('should explain a long answer to a button', () => {
      expect(problemLines({ kind: 'too_long', limit: 200 })).toEqual([
        'Ответ на кнопку — не длиннее 200 знаков.',
        'Telegram показывает его всплывающей подсказкой и лишнее обрезает.',
        'Что сделать: сократите текст.',
      ])
    })
  })

  describe('ownText', () => {
    it.each([
      ['an empty field', ''],
      ['spaces only', '   '],
      ['the default text', 'Текст по умолчанию'],
      ['the default text with spaces at the edges', '  Текст по умолчанию  '],
    ])('should return an empty string for %s', (_name, value) => {
      expect(ownText(value, 'Текст по умолчанию')).toBe('')
    })

    it('should return the own text without the spaces at the edges', () => {
      expect(ownText('  Свой текст  ', 'Текст по умолчанию')).toBe('Свой текст')
    })
  })

  describe('changesOf', () => {
    const saved = [
      text('welcome', { changed: true, text: 'Свой привет', defaultText: 'Привет' }),
      text('deliveryFailed', { defaultText: 'Не дошло' }),
      text('technicalError', { defaultText: 'Сбой' }),
    ]

    it('should send only the keys that changed', () => {
      const draft = { welcome: 'Свой привет', deliveryFailed: '  Не отправилось  ', technicalError: 'Сбой' }

      expect(changesOf(draft, saved)).toEqual({ deliveryFailed: 'Не отправилось' })
    })

    it('should send an empty string for a removed own text', () => {
      expect(changesOf({ welcome: '', deliveryFailed: 'Не дошло', technicalError: 'Сбой' }, saved)).toEqual({
        welcome: '',
      })
      expect(
        changesOf({ welcome: 'Привет', deliveryFailed: 'Не дошло', technicalError: 'Сбой' }, saved),
      ).toEqual({ welcome: '' })
    })

    it('should send nothing when the draft is the saved state', () => {
      expect(changesOf({ welcome: 'Свой привет', deliveryFailed: 'Не дошло', technicalError: 'Сбой' }, saved)).toEqual(
        {},
      )
    })

    it('should send nothing when a stored own text is already the same as the default', () => {
      const texts = [text('welcome', { changed: true, text: 'Привет', defaultText: 'Привет' })]

      expect(changesOf({ welcome: 'Привет' }, texts)).toEqual({})
    })
  })

  describe('groupTexts', () => {
    it('should keep the groups and the order of the server', () => {
      const groups = groupTexts([
        text('welcome', { group: 'Приветствие' }),
        text('deliveryFailed', { group: 'Если что-то пошло не так' }),
        text('technicalError', { group: 'Если что-то пошло не так' }),
        text('welcome2', { group: 'Приветствие' }),
      ])

      expect(groups.map((group) => group.title)).toEqual(['Приветствие', 'Если что-то пошло не так'])
      expect(groups[0]?.items.map((item) => [item.key, item.label])).toEqual([
        ['welcome', 'В Telegram'],
        ['welcome2', 'welcome2'],
      ])
      expect(groups[1]?.items.map((item) => item.key)).toEqual(['deliveryFailed', 'technicalError'])
    })

    it('should take the hint from the labels of the texts', () => {
      const groups = groupTexts([text('deliveryFailed', { group: 'Если что-то пошло не так' })])

      expect(groups[0]?.items[0]).toMatchObject({
        label: 'Сообщение не доставлено',
        hint: 'Сообщение посетителя не дошло до сотрудников.',
      })
    })

    it('should leave out the welcome of the site chat', () => {
      const groups = groupTexts([
        text('welcome', { group: 'Приветствие' }),
        text('webOnboarding.welcome', { group: 'Приветствие' }),
      ])

      expect(groups[0]?.items.map((item) => item.key)).toEqual(['welcome'])
    })

    it('should give every text of the tab its own label', () => {
      const labels = groupTexts(ALL_KEYS.map((key) => text(key)))
        .flatMap((group) => group.items)
        .map((item) => item.label)

      expect(labels).toHaveLength(ALL_KEYS.length)
      expect(new Set(labels).size).toBe(ALL_KEYS.length)
      // Без подписи поле называется именем ключа — это не своя подпись
      expect(labels.filter((label) => ALL_KEYS.includes(label))).toEqual([])
    })
  })

  describe('problemsOf', () => {
    it('should find problems of the edited texts only, by key', () => {
      const texts = [
        text('welcome', { defaultText: 'Привет' }),
        text('deliveryFailed', { defaultText: 'Не дошло' }),
        text('technicalError', { text: '{imya}', defaultText: '{imya}' }),
      ]
      const draft = { welcome: 'Здравствуйте, {name', deliveryFailed: 'Не дошло', technicalError: '{imya}' }

      expect(problemsOf(texts, draft)).toEqual({
        welcome: { kind: 'unclosed_brace', fragment: '{name' },
      })
    })

    it('should return nothing when every edited text can be sent', () => {
      const texts = [text('welcome', { defaultText: 'Привет' })]

      expect(problemsOf(texts, { welcome: '  ' })).toEqual({})
    })
  })

  describe('blockedRow', () => {
    it('should name the first field with a problem, in the order of the screen', () => {
      const groups = groupTexts([
        text('welcome', { group: 'Приветствие' }),
        text('deliveryFailed', { group: 'Если что-то пошло не так' }),
        text('technicalError', { group: 'Если что-то пошло не так' }),
      ])
      const problems = {
        technicalError: { kind: 'placeholders_only' } as const,
        deliveryFailed: { kind: 'placeholders_only' } as const,
      }

      expect(blockedRow(groups, problems)).toMatchObject({ key: 'deliveryFailed' })
      expect(blockedRow(groups, {})).toBeUndefined()
    })
  })

  describe('blockedCaption', () => {
    it('should say which text of which group keeps the form from being saved', () => {
      const row = { ...text('welcome', { group: 'Приветствие' }), label: 'В Telegram', hint: '' }

      expect(blockedCaption(row)).toBe(
        'Сохранить нельзя, пока в группе «Приветствие» не исправлен текст «В Telegram».',
      )
    })
  })

  describe('maxLengthOf', () => {
    it('should hold an answer to a button to the limit of Telegram', () => {
      expect(maxLengthOf('callbacks.thanksClosed')).toBe(CALLBACK_TEXT_MAX_LENGTH)
      expect(maxLengthOf('welcome')).toBe(SERVICE_TEXT_MAX_LENGTH)
    })
  })

  describe('changedCaption', () => {
    it.each([
      [1, '1 текст изменён'],
      [2, '2 текста изменены'],
      [5, '5 текстов изменены'],
      [21, '21 текст изменён'],
    ])('should describe %i changed texts', (count, caption) => {
      expect(changedCaption(count)).toBe(caption)
    })
  })

  describe('savedSummary', () => {
    it('should say how many texts are the project’s own', () => {
      expect(savedSummary(1)).toBe(
        'Изменён 1 текст. Посетители увидят его со следующего сообщения бота — уже отправленные сообщения не меняются.',
      )
      expect(savedSummary(2)).toBe(
        'Изменены 2 текста. Посетители увидят их со следующего сообщения бота — уже отправленные сообщения не меняются.',
      )
    })

    it.each([
      [11, 'Изменены 11 текстов. Посетители увидят их'],
      [21, 'Изменён 21 текст. Посетители увидят его'],
    ])('should agree with the count %i', (count, start) => {
      expect(savedSummary(count)).toBe(
        `${start} со следующего сообщения бота — уже отправленные сообщения не меняются.`,
      )
    })

    it('should say that the project has no own texts', () => {
      expect(savedSummary(0)).toBe('Своих текстов больше нет: посетители получают тексты по умолчанию.')
    })
  })

  describe('TEXT_PLACEHOLDERS', () => {
    it('should list the six placeholders: four filled by the bot and two set by the service owner', () => {
      expect(TEXT_PLACEHOLDERS.map((item) => item.name)).toEqual([
        'name',
        'site',
        'phone',
        'days',
        'service',
        'help',
      ])
      for (const item of TEXT_PLACEHOLDERS) {
        expect(item.what, item.name).not.toBe('')
        expect(item.source, item.name).not.toBe('')
      }
    })
  })
})
