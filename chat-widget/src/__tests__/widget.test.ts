import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ChatWidget, WIDGET_KEY_UNKNOWN_MESSAGE } from '../widget'
import { PRESENCE_TIMEOUT_MS } from '../transport/http'
import { MISSING_SERVER_URLS_MESSAGE } from '../types/config'
import type { Message } from '../types'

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

    function presenceCalls() {
      return mockFetch.mock.calls.filter(([url]) => String(url).includes('/api/chat/presence'))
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
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('should report presence with the project key on start', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 204, json: () => Promise.resolve({}) })
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(mockFetch).toHaveBeenCalledWith(
        `https://chat.example.com/api/chat/presence?key=${KEY}`,
        { method: 'POST', signal: expect.any(AbortSignal) }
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
      expect(presenceCalls()).toHaveLength(1)
    })

    it('should show the button when the presence signal gets no answer in time', async () => {
      vi.useFakeTimers()
      mockFetch.mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            })
          })
      )
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      const started = widget.init()
      await vi.advanceTimersByTimeAsync(PRESENCE_TIMEOUT_MS)
      await started

      expect(document.querySelector('.chat-button')).not.toBeNull()
    })

    it('should send one presence signal and mount one button when init runs twice at once', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 204, json: () => Promise.resolve({}) })
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await Promise.all([widget.init(), widget.init()])

      const presenceCalls = mockFetch.mock.calls.filter(([url]) =>
        String(url).includes('/api/chat/presence')
      )
      expect(presenceCalls).toHaveLength(1)
      expect(document.querySelectorAll('.chat-button')).toHaveLength(1)
    })

    it('should warn once when open is called while the first init waits for the key check', async () => {
      mockFetch.mockResolvedValue(keyUnknownResponse())
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await Promise.all([widget.init(), widget.open()])

      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(presenceCalls()).toHaveLength(1)
      expect(document.querySelector('.chat-button')).toBeNull()
    })

    it('should still show the button when the presence signal fails', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) })
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(document.querySelector('.chat-button')).not.toBeNull()
    })

    it('should open the web socket at an address with the project key and the session', async () => {
      const socketUrls: string[] = []
      class FakeWebSocket {
        static readonly OPEN = 1
        readyState = 0
        constructor(url: string) {
          socketUrls.push(url)
        }
        close(): void {}
      }
      vi.stubGlobal('WebSocket', FakeWebSocket)
      mockFetch.mockImplementation((url: string) =>
        Promise.resolve(
          String(url).includes('/api/chat/init')
            ? {
                ok: true,
                status: 200,
                json: () => Promise.resolve({ success: true, data: { sessionId: 's1', hasHistory: false } })
              }
            : { ok: true, status: 204, json: () => Promise.resolve({ success: true, data: {} }) }
        )
      )
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.open()

      expect(socketUrls).toEqual([`wss://chat.example.com/ws/chat?key=${KEY}&session=s1`])
    })
  })

  describe('settings from the server', () => {
    const mockFetch = vi.fn()
    let widget: ChatWidget | null = null
    const SERVER_SETTINGS = {
      operatorName: 'Анна, Мебель Дом',
      avatarUrl: null,
      color: '#0f766e',
      position: 'left',
      variant: 'auto',
      greeting: 'Здравствуйте! Я Анна.',
      sound: true,
      notifications: true,
      autoOpen: false
    }

    /** Answers by address: presence 204, settings as given, bot info for an old server */
    function serve(settings: unknown) {
      mockFetch.mockImplementation((url: string) => {
        if (url.includes('/api/chat/widget-settings')) {
          return Promise.resolve(
            settings === null
              ? { ok: false, status: 404, json: () => Promise.resolve({}) }
              : { ok: true, status: 200, json: () => Promise.resolve({ success: true, data: settings }) }
          )
        }
        if (url.includes('/api/chat/bot-info')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({ data: { name: 'Бот', username: 'bot', avatarUrl: '/api/chat/bot-avatar' } })
          })
        }
        return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) })
      })
    }

    function header(): string | null | undefined {
      return document.querySelector('.chat-header__title')?.textContent
    }

    beforeEach(() => {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = `${ADDRESSES.baseUrl}/base.css`
      document.head.appendChild(link)
      mockFetch.mockReset()
      vi.stubGlobal('fetch', mockFetch)
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      // jsdom has no scrolling; the greeting scrolls the message list to the end
      Element.prototype.scrollTo = vi.fn()
    })

    afterEach(() => {
      widget?.destroy()
      widget = null
      document.head.innerHTML = ''
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('should show the color, side and name from the project settings', async () => {
      serve(SERVER_SETTINGS)
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(mockFetch).toHaveBeenCalledWith(
        `https://chat.example.com/api/chat/widget-settings?key=${KEY}`,
        { signal: expect.any(AbortSignal) }
      )
      const button = document.querySelector<HTMLElement>('.chat-button')!
      expect(button.style.getPropertyValue('--chat-primary')).toBe('#0f766e')
      expect(button.style.left).toBe('20px')
      expect(header()).toBe('Анна, Мебель Дом')
      expect(document.querySelector('.chat-header__avatar-initial')?.textContent).toBe('А')
      expect(mockFetch.mock.calls.some(([url]) => String(url).includes('/api/chat/bot-info'))).toBe(false)
    })

    it('should draw no greeting of its own: the only greeting comes from the server in the chat', async () => {
      serve(SERVER_SETTINGS)
      widget = new ChatWidget({ ...ADDRESSES, key: KEY })

      await widget.init()

      expect(document.querySelector('.chat-messages')).not.toBeNull()
      expect(document.querySelector('.chat-messages')?.textContent).not.toContain('Здравствуйте! Я Анна.')
    })

    it('should set no color of its own while the server gives the standard color', async () => {
      serve({ ...SERVER_SETTINGS, color: '#0066cc', position: 'right' })
      widget = new ChatWidget(ADDRESSES)

      await widget.init()

      expect(document.querySelector('.chat-button')?.getAttribute('style')).toBeNull()
      const wrapper = document.querySelector<HTMLElement>('.chat-widget')!
      expect(wrapper.style.getPropertyValue('--chat-primary')).toBe('')
      expect(wrapper.style.getPropertyValue('--chat-primary-light')).toBe('')
    })

    it('should keep what the embed code sets explicitly over the server settings', async () => {
      serve(SERVER_SETTINGS)
      widget = new ChatWidget({ ...ADDRESSES, key: KEY, position: 'right', theme: { brandColor: '#ff0000' } })

      await widget.init()

      const button = document.querySelector<HTMLElement>('.chat-button')!
      expect(button.style.left).toBe('')
      expect(button.style.getPropertyValue('--chat-primary')).toBe('#ff0000')
    })

    it('should keep the old look and take the bot info when the server has no settings', async () => {
      serve(null)
      widget = new ChatWidget(ADDRESSES)

      await widget.init()
      await vi.waitFor(() => {
        expect(header()).toBe('Бот')
      })

      const button = document.querySelector<HTMLElement>('.chat-button')!
      expect(button.getAttribute('style')).toBeNull()
      expect(document.querySelector('.chat-header__avatar-img')?.getAttribute('src')).toBe(
        'https://chat.example.com/api/chat/bot-avatar'
      )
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
