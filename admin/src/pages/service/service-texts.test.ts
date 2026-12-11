import { describe, expect, it } from 'vitest'
import { customCaption, groupTexts, TEXT_GROUPS, unknownPlaceholders } from './service-texts'

describe('service-texts', () => {
  describe('unknownPlaceholders', () => {
    it('should list placeholders that are not known, once each', () => {
      expect(unknownPlaceholders('Привет, {name}! {imya} {imya} {} {service}')).toEqual(['imya', ''])
    })

    it('should accept a text with known placeholders only', () => {
      expect(unknownPlaceholders('{name} {site} {phone} {days} {service} {help}')).toEqual([])
    })
  })

  describe('customCaption', () => {
    it.each([
      [0, 'везде по умолчанию'],
      [1, 'свой текст у 1 проекта из 30'],
      [2, 'свой текст у 2 проектов из 30'],
      [11, 'свой текст у 11 проектов из 30'],
      [21, 'свой текст у 21 проекта из 30'],
    ])('should describe %i projects', (count, caption) => {
      expect(customCaption(count, 30)).toBe(caption)
    })
  })

  describe('groupTexts', () => {
    it('should put texts into groups and unknown keys into the last group', () => {
      const text = (key: string) => ({ key, text: key, defaultText: key, customProjects: 0 })

      const groups = groupTexts([text('welcome'), text('new.key')])

      expect(groups.map((group) => group.title)).toEqual(['Приветствие', 'Другие тексты'])
      expect(groups[0]?.items[0]).toMatchObject({ key: 'welcome', label: 'В Telegram' })
      expect(groups[1]?.items[0]).toMatchObject({ key: 'new.key', label: 'new.key' })
    })

    it('should name the eight answers to buttons that the visitor sees', () => {
      const keys = [
        'callbacks.thanksClosed',
        'callbacks.alreadyClosed',
        'callbacks.closeError',
        'callbacks.ticketNotFound',
        'callbacks.notYourTicket',
        'callbacks.phoneConfirmed',
        'callbacks.userNotFound',
        'callbacks.unknownCommand',
      ]

      const groups = groupTexts(keys.map((key) => ({ key, text: key, defaultText: key, customProjects: 0 })))

      expect(groups.map((group) => group.title)).toEqual(['Ответы на кнопки'])
      expect(groups[0]?.items.map((item) => [item.key, item.label, item.hint])).toEqual([
        [
          'callbacks.thanksClosed',
          'Обращение закрыто',
          'Посетитель нажал «Закрыть обращение» — и обращение закрылось.',
        ],
        [
          'callbacks.alreadyClosed',
          'Обращение уже закрыто',
          'Посетитель нажал «Закрыть обращение» по обращению, которое уже закрыто.',
        ],
        [
          'callbacks.closeError',
          'Не удалось закрыть обращение',
          'Посетитель нажал «Закрыть обращение», а закрыть не получилось.',
        ],
        [
          'callbacks.ticketNotFound',
          'Обращение не найдено',
          'Кнопка относится к обращению, которого у бота нет.',
        ],
        [
          'callbacks.notYourTicket',
          'Это не ваше обращение',
          'Кнопку нажал не тот посетитель, чьё это обращение.',
        ],
        ['callbacks.phoneConfirmed', 'Телефон подтверждён', 'Посетитель нажал «Телефон актуален».'],
        [
          'callbacks.userNotFound',
          'Посетитель не найден',
          'Кнопку нажал человек, о котором боту ничего не известно.',
        ],
        [
          'callbacks.unknownCommand',
          'Неизвестная команда',
          'Посетитель нажал кнопку, которую бот не понимает.',
        ],
      ])
    })

    it('should name the hint that offers to keep the old phone', () => {
      const key = 'onboarding.keepOldPhoneHint'

      const groups = groupTexts([{ key, text: key, defaultText: key, customProjects: 0 }])

      expect(groups.map((group) => group.title)).toEqual(['Просьба оставить телефон'])
      expect(groups[0]?.items[0]).toMatchObject({
        key,
        label: 'Подсказка: оставить прежний номер',
        hint: 'Посетитель нажал «Изменить»: под этим текстом бот показывает кнопку «Оставить старый».',
      })
    })

    it('should leave the three answers to the staff group out', () => {
      const known = TEXT_GROUPS.flatMap((group) => group.items.map((item) => item.key))

      expect(known).not.toContain('callbacks.statusChanged')
      expect(known).not.toContain('callbacks.statusAlreadySet')
      expect(known).not.toContain('callbacks.statusChangeError')
    })
  })
})
