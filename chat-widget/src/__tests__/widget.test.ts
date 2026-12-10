import { describe, it, expect } from 'vitest'
import { ChatWidget } from '../widget'
import { MISSING_SERVER_URLS_MESSAGE } from '../types/config'
import type { Message } from '../types'

describe('widget', () => {
  describe('constructor', () => {
    it('should refuse to start without the server addresses', () => {
      expect(() => new ChatWidget()).toThrow(MISSING_SERVER_URLS_MESSAGE)
    })

    it('should refuse to start when only some addresses are given', () => {
      expect(() => new ChatWidget({ apiUrl: 'https://chat.example.com' })).toThrow(
        MISSING_SERVER_URLS_MESSAGE
      )
    })

    it('should start when all addresses are given', () => {
      expect(
        () =>
          new ChatWidget({
            apiUrl: 'https://chat.example.com',
            wsUrl: 'wss://chat.example.com/ws/chat',
            baseUrl: 'https://chat.example.com/chat-widget'
          })
      ).not.toThrow()
    })
  })

  describe('resolveMediaUrls', () => {
    it('should keep the signature of a server media link when making it absolute', () => {
      const widget = new ChatWidget({
        apiUrl: 'https://chat.example.com/',
        wsUrl: 'wss://chat.example.com/ws/chat',
        baseUrl: 'https://chat.example.com/chat-widget'
      })
      const signed = '/api/media/AgACAgIAAxkBphoto?p=7&e=1797000000&s=abc_-DEF'
      const message: Message = {
        id: 'msg-1',
        text: '',
        from: 'support',
        timestamp: '2026-12-11T10:00:00.000Z',
        imageUrl: signed,
        fileUrl: signed
      }

      const resolved = (
        widget as unknown as { resolveMediaUrls(m: Message): Message }
      ).resolveMediaUrls(message)

      expect(resolved.imageUrl).toBe('https://chat.example.com' + signed)
      expect(resolved.fileUrl).toBe('https://chat.example.com' + signed)
    })
  })
})
