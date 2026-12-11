import { describe, expect, it } from 'vitest'
import { contactTime, sourcePage, telHref } from './lead-format'

describe('lead-format', () => {
  describe('contactTime', () => {
    const now = new Date(2026, 11, 11, 10, 0)

    it('should say today and yesterday by the calendar day', () => {
      expect(contactTime(new Date(2026, 11, 11, 0, 5).toISOString(), now)).toBe('сегодня, 00:05')
      expect(contactTime(new Date(2026, 11, 10, 23, 59).toISOString(), now)).toBe('вчера, 23:59')
    })

    it('should give the day and month for older dates and the year for another year', () => {
      expect(contactTime(new Date(2026, 10, 29, 18, 22).toISOString(), now)).toBe('29 ноября, 18:22')
      expect(contactTime(new Date(2025, 2, 3, 9, 40).toISOString(), now)).toBe('3 марта 2025, 09:40')
    })
  })

  describe('sourcePage', () => {
    it('should drop the domain and keep the path with the query', () => {
      expect(sourcePage('https://mebel-dom.example/kuhni/na-zakaz?utm=1')).toBe('/kuhni/na-zakaz?utm=1')
    })

    it('should keep a value that is not an address', () => {
      expect(sourcePage('kuhni')).toBe('kuhni')
    })
  })

  describe('telHref', () => {
    it('should keep only digits and plus', () => {
      expect(telHref('+7 (917) 000-00-17')).toBe('tel:+79170000017')
    })
  })
})
