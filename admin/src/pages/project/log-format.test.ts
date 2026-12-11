import { describe, expect, it } from 'vitest'
import type { LogItem } from '../../api/logs'
import { errorsCaption, groupByDay, noErrorsTitle, repeatsText, ROW_NOTES, zoneLabel } from './log-format'

const ZONE = 'Europe/Saratov'
/** 11:05 по Саратову (UTC+4) */
const NOW = new Date('2026-12-11T07:05:00Z')

function item(lastOccurredAt: string): LogItem {
  return {
    id: lastOccurredAt,
    severity: 'INFO',
    kind: 'BOT',
    code: 'BOT_CONNECTED',
    message: 'Бот подключён к проекту.',
    repeatCount: 1,
    lastOccurredAt,
    userId: null,
  }
}

describe('log-format', () => {
  it('should link a foreign domain warning to the site settings tab', () => {
    expect(ROW_NOTES.WIDGET_FOREIGN_ORIGIN?.path).toBe('settings/site')
  })

  describe('groupByDay', () => {
    it('should group events by the days of the project time zone, the newest day first', () => {
      const days = groupByDay(
        [
          item('2026-12-11T10:07:00Z'),
          item('2026-12-11T07:20:00Z'),
          item('2026-12-10T14:40:00Z'),
          item('2026-12-08T08:00:00Z'),
        ],
        ZONE,
        NOW,
      )

      expect(days.map((day) => day.title)).toEqual(['Сегодня, 11 декабря', 'Вчера, 10 декабря', '8 декабря'])
      expect(days.map((day) => day.items.map((entry) => entry.clock))).toEqual([
        ['14:07', '11:20'],
        ['18:40'],
        ['12:00'],
      ])
    })

    it('should take the day from the project zone, not from the clock of the browser', () => {
      // 21:05 по UTC — в Саратове уже 4 декабря
      const [day] = groupByDay([item('2026-12-03T21:05:00Z')], ZONE, new Date('2026-12-04T10:00:00Z'))

      expect(day?.title).toBe('Сегодня, 4 декабря')
      expect(day?.items[0]?.clock).toBe('01:05')
    })

    it('should keep apart the same day number in different months', () => {
      const days = groupByDay([item('2026-11-10T10:00:00Z'), item('2026-10-10T10:00:00Z')], ZONE, NOW)

      expect(days.map((day) => day.title)).toEqual(['10 ноября', '10 октября'])
    })

    it('should give the year for a day of another year', () => {
      const [day] = groupByDay([item('2025-12-20T08:00:00Z')], ZONE, NOW)

      expect(day?.title).toBe('20 декабря 2025')
    })

    it('should return no days for no events', () => {
      expect(groupByDay([], ZONE, NOW)).toEqual([])
    })
  })

  describe('repeatsText', () => {
    it.each([
      [1, ''],
      [2, '2 раза'],
      [3, '3 раза'],
      [5, '5 раз'],
      [11, '11 раз'],
      [21, '21 раз'],
      [22, '22 раза'],
    ])('should write %i as «%s»', (count, text) => {
      expect(repeatsText(count)).toBe(text)
    })
  })

  describe('errorsCaption', () => {
    it.each([
      [4, '30d', 'Найдено 4 ошибки за 30 дней.'],
      [21, '30d', 'Найдено 21 ошибка за 30 дней.'],
      [1, '7d', 'Найдена 1 ошибка за 7 дней.'],
      [5, 'today', 'Найдено 5 ошибок за сегодня.'],
    ] as const)('should count %i errors for %s', (count, period, text) => {
      expect(errorsCaption(count, period)).toBe(text)
    })
  })

  describe('noErrorsTitle', () => {
    it.each([
      ['30d', 'За 30 дней ошибок не было'],
      ['7d', 'За 7 дней ошибок не было'],
      ['today', 'Сегодня ошибок не было'],
    ] as const)('should name the period %s', (period, text) => {
      expect(noErrorsTitle(period)).toBe(text)
    })
  })

  describe('zoneLabel', () => {
    it('should name the city and the hours of a known zone as on the timing tab', () => {
      expect(zoneLabel('Europe/Saratov')).toBe('Саратов (UTC+4)')
      expect(zoneLabel('Europe/Moscow')).toBe('Москва (UTC+3)')
    })

    it('should show the zone name for an unknown one', () => {
      expect(zoneLabel('Asia/Tokyo')).toBe('Asia/Tokyo')
    })
  })
})
