import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ChatWidget, WIDGET_KEY_UNKNOWN_MESSAGE } from '../widget'
import { MISSING_SERVER_URLS_MESSAGE } from '../types/config'

const ADDRESSES = {
  apiUrl: 'https://chat.example.com',
  wsUrl: 'wss://chat.example.com/ws/chat',
  baseUrl: 'https://chat.example.com/chat-widget'
}
const KEY = 'pk_' + 'a'.repeat(32)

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
      expect(() => new ChatWidget(ADDRESSES)).not.toThrow()
    })
  })

  describe('init', () => {
    const mockFetch = vi.fn()
    let warnSpy: ReturnType<typeof vi.spyOn>
    let widget: ChatWidget | null = null

    function keyUnknownResponse() {
      return {
        ok: false,
        status: 404,
        json: () =>
          Promise.resolve({
            success: false,
            error: { code: 'WIDGET_KEY_UNKNOWN', message: 'Unknown widget key' }
          })
      }
    }

    beforeEach(() => {
      // jsdom never loads stylesheets: an already present link lets loadCSS resolve at once
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = `${ADDRESSES.baseUrl}/base.css`
      document.head.appendChild(link)
      mockFetch.mockReset()
      vi.stubGlobal('fetch', mockFetch)
      vi.spyOn(console, 'log').mockImplementation(() => {})
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
      widget?.destroy()
      widget = null
      document.head.innerHTML = ''
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('should report presence with the project key on start', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 204, json: () => Promise.resolve({}) })
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(mockFetch).toHaveBeenCalledWith(
        `https://chat.example.com/api/chat/presence?key=${KEY}`,
        { method: 'POST' }
      )
      expect(document.querySelector('.chat-button')).not.toBeNull()
    })

    it('should not show the button and warn once when the key is unknown', async () => {
      mockFetch.mockResolvedValue(keyUnknownResponse())
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()
      await widget.init()
      await widget.open()

      expect(document.querySelector('.chat-button')).toBeNull()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(WIDGET_KEY_UNKNOWN_MESSAGE)
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('should still show the button when the presence signal fails', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) })
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(document.querySelector('.chat-button')).not.toBeNull()
    })
  })
})
