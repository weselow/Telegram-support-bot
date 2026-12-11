import { describe, expect, it } from 'vitest'
import { dayAndClock, describeReason, ticketSource, visitorName } from './ticket-format'

describe('ticket-format', () => {
  describe('visitorName', () => {
    it('should join the name and the Telegram name', () => {
      expect(visitorName({ name: 'Марина', tgUsername: 'marina_home', tgUserId: '1' })).toBe('Марина · @marina_home')
      expect(visitorName({ name: null, tgUsername: 'dasha_design', tgUserId: '2' })).toBe('@dasha_design')
    })

    it('should call a visitor of the site without Telegram by that name', () => {
      expect(visitorName({ name: null, tgUsername: null, tgUserId: null })).toBe('Посетитель сайта')
      expect(visitorName({ name: null, tgUsername: null, tgUserId: '3' })).toBe('Без имени')
    })
  })

  describe('ticketSource', () => {
    it('should give the page, or the Telegram note, or a dash', () => {
      expect(ticketSource({ sourceUrl: 'https://mebel-dom.example/oplata', tgUserId: null })).toBe('/oplata')
      expect(ticketSource({ sourceUrl: null, tgUserId: '1' })).toBe('написал боту в Telegram')
      expect(ticketSource({ sourceUrl: null, tgUserId: null })).toBe('—')
    })
  })

  describe('dayAndClock', () => {
    it('should split the day from the time', () => {
      const now = new Date(2026, 11, 11, 10, 0)
      expect(dayAndClock(new Date(2026, 10, 29, 18, 22).toISOString(), now)).toEqual({ day: '29 ноября', clock: '18:22' })
      expect(dayAndClock(new Date(2026, 11, 11, 9, 5).toISOString(), now)).toEqual({ day: 'сегодня', clock: '09:05' })
    })
  })

  describe('describeReason', () => {
    it('should explain a known code with the place', () => {
      expect(describeReason('TOPIC: no_topic')).toBe('В группу: у обращения нет темы в группе')
    })

    it('should keep a Telegram description and join several reasons', () => {
      expect(describeReason('TOPIC: Forbidden: bot was kicked; WEB: bot_not_running')).toBe(
        'В группу: Forbidden: bot was kicked; В чат на сайте: бот проекта не запущен',
      )
    })

    it('should keep text that is not in the usual format', () => {
      expect(describeReason('something broke')).toBe('something broke')
    })
  })
})
