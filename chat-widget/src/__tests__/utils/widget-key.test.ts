import { describe, it, expect } from 'vitest'
import { withWidgetKey } from '../../utils/widget-key'

const KEY = 'pk_' + 'a'.repeat(32)

describe('withWidgetKey', () => {
  it('should leave the address as is without a key', () => {
    expect(withWidgetKey('https://chat.example.com/api/chat/init', undefined)).toBe(
      'https://chat.example.com/api/chat/init'
    )
  })

  it('should add the key as the first url parameter', () => {
    expect(withWidgetKey('wss://chat.example.com/ws/chat', KEY)).toBe(
      `wss://chat.example.com/ws/chat?key=${KEY}`
    )
  })

  it('should add the key after the existing parameters', () => {
    expect(withWidgetKey('https://chat.example.com/api/chat/history?limit=50', KEY)).toBe(
      `https://chat.example.com/api/chat/history?limit=50&key=${KEY}`
    )
  })

  it('should encode a key with special characters', () => {
    expect(withWidgetKey('https://chat.example.com/x', 'a&b c')).toBe(
      'https://chat.example.com/x?key=a%26b%20c'
    )
  })
})
