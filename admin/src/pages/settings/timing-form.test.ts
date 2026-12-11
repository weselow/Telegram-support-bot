import { describe, expect, it } from 'vitest'
import { inHours, nowIn, plural, seniorLabel, shortTime, validateTiming, type TimingDraft } from './timing-form'

const DRAFT: TimingDraft = {
  first: '10',
  second: '30',
  escalation: '120',
  autoclose: '7',
  timezone: 'Europe/Saratov',
  senior: '111',
}

describe('timing-form', () => {
  describe('validateTiming', () => {
    it('should accept terms in order', () => {
      expect(validateTiming(DRAFT)).toEqual({})
    })

    it.each(['0', '1.5', '', 'abc', '10081'])('should refuse the minutes %j', (value) => {
      expect(validateTiming({ ...DRAFT, first: value }).first).toHaveLength(1)
    })

    it('should refuse the senior message before the second reminder', () => {
      expect(validateTiming({ ...DRAFT, escalation: '20' }).escalation?.[0]).toBe(
        'Сообщение старшему (20 минут) стоит раньше второго напоминания (30 минут).',
      )
    })
  })

  it('should decline the nouns by the number', () => {
    expect([1, 2, 5, 11, 21, 22, 112].map((n) => plural(n, ['минута', 'минуты', 'минут']))).toEqual([
      'минута',
      'минуты',
      'минут',
      'минут',
      'минута',
      'минуты',
      'минут',
    ])
  })

  it('should write the hours of a term', () => {
    expect(inHours(45)).toBe('')
    expect(inHours(120)).toBe('это 2 часа')
    expect(inHours(90)).toBe('это 1 час 30 минут')
    expect(shortTime(10)).toBe('10 мин')
    expect(shortTime(120)).toBe('2 ч')
    expect(shortTime(90)).toBe('1 ч 30 мин')
  })

  it('should name a former admin by the number', () => {
    expect(
      seniorLabel({ tgUserId: '800', name: null, username: null, isOwner: false, inGroup: false, canMessage: true }),
    ).toBe('Номер 800 — уже не администратор группы')
  })

  it('should show the time of the chosen zone', () => {
    expect(nowIn('Asia/Omsk', new Date('2026-12-01T09:20:00Z'))).toBe('Сейчас у вас 15:20, 1 декабря.')
    expect(nowIn('Mars/Olympus')).toBe('')
  })
})
