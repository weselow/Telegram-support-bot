import { describe, expect, it } from 'vitest'
import { isBotToken } from './bot-token'

describe('bot-token', () => {
  it('should accept a token with spaces around it', () => {
    expect(isBotToken(' 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0\n')).toBe(true)
  })

  it.each(['mebel_dom_support_bot', '@mebel_dom_support_bot', '123456789:AAH', '', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0'])(
    'should refuse %j',
    (value) => {
      expect(isBotToken(value)).toBe(false)
    },
  )
})
