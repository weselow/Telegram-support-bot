import { describe, it, expect } from 'vitest'
import {
  isServerWidgetSettings,
  mergeServerSettings,
  type ServerWidgetSettings
} from '../../utils/server-settings'

const SERVER: ServerWidgetSettings = {
  operatorName: 'Анна',
  avatarUrl: null,
  color: '#0f766e',
  position: 'left',
  variant: 'drawer',
  sound: false,
  notifications: false,
  autoOpen: true
}

describe('server-settings', () => {
  describe('isServerWidgetSettings', () => {
    it('should accept a complete answer', () => {
      expect(isServerWidgetSettings(SERVER)).toBe(true)
      expect(isServerWidgetSettings({ ...SERVER, avatarUrl: '/api/chat/bot-avatar' })).toBe(true)
    })

    it('should refuse a broken or partial answer', () => {
      expect(isServerWidgetSettings(null)).toBe(false)
      expect(isServerWidgetSettings({ ...SERVER, position: 'top' })).toBe(false)
      expect(isServerWidgetSettings({ ...SERVER, sound: 'yes' })).toBe(false)
      expect(isServerWidgetSettings({ name: 'Бот', avatarUrl: null })).toBe(false)
    })
  })

  describe('mergeServerSettings', () => {
    it('should take from the server everything the page did not set', () => {
      expect(mergeServerSettings({ apiUrl: 'https://chat.example.com' }, SERVER)).toEqual({
        apiUrl: 'https://chat.example.com',
        variant: 'drawer',
        position: 'left',
        sound: false,
        notifications: false,
        autoOpen: true,
        theme: { brandColor: '#0f766e' }
      })
    })

    it('should keep what the page set explicitly', () => {
      const merged = mergeServerSettings(
        { position: 'right', autoOpen: false, theme: { brandColor: '#ff0000' } },
        SERVER
      )

      expect(merged.position).toBe('right')
      expect(merged.autoOpen).toBe(false)
      expect(merged.theme).toEqual({ brandColor: '#ff0000' })
      expect(merged.variant).toBe('drawer')
    })

    it('should not let an undefined page key wipe the server value', () => {
      expect(mergeServerSettings({ sound: undefined }, SERVER).sound).toBe(false)
    })

    it('should leave the stylesheet color while the server gives the standard one', () => {
      expect(mergeServerSettings({}, { ...SERVER, color: '#0066cc' }).theme).toEqual({})
      expect(mergeServerSettings({}, { ...SERVER, color: '#0066CC' }).theme).toEqual({})
    })

    it('should skip the server color under the chatgpt theme of the page', () => {
      expect(mergeServerSettings({ themePreset: 'chatgpt' }, SERVER).theme).toEqual({})
    })
  })
})
