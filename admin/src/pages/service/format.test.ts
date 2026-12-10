import { describe, expect, it } from 'vitest'
import { formatWhen, personLabel, plural } from './format'

describe('formatWhen', () => {
  const now = new Date(2026, 11, 10, 16, 10)

  it.each([
    [new Date(2026, 11, 10, 11, 20), 'сегодня, 11:20'],
    [new Date(2026, 11, 9, 19, 5), 'вчера, 19:05'],
    [new Date(2026, 10, 29, 14, 48), '29 ноября, 14:48'],
    [new Date(2025, 0, 3, 8, 0), '3 января 2025, 08:00'],
  ])('should describe %s', (date, text) => {
    expect(formatWhen(date.toISOString(), now)).toBe(text)
  })

  it('should call the last day of the previous month yesterday', () => {
    expect(formatWhen(new Date(2026, 10, 30, 9, 0).toISOString(), new Date(2026, 11, 1, 10, 0))).toBe(
      'вчера, 09:00',
    )
  })
})

describe('plural', () => {
  it.each([
    [1, '1 аккаунт'],
    [3, '3 аккаунта'],
    [5, '5 аккаунтов'],
    [11, '11 аккаунтов'],
    [21, '21 аккаунт'],
    [112, '112 аккаунтов'],
  ])('should write %i', (count, text) => {
    expect(plural(count, ['аккаунт', 'аккаунта', 'аккаунтов'])).toBe(text)
  })
})

describe('personLabel', () => {
  it('should prefer the Telegram username, then the name, then the number', () => {
    expect(personLabel({ id: 1, tgUsername: 'olga', name: 'Ольга' })).toBe('@olga')
    expect(personLabel({ id: 1, tgUsername: null, name: 'Ольга' })).toBe('Ольга')
    expect(personLabel({ id: 7, tgUsername: null, name: null })).toBe('Аккаунт №7')
  })
})
