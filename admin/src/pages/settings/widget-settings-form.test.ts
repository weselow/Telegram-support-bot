import { describe, expect, it } from 'vitest'
import type { WidgetSettings } from '../../api/widget-settings'
import { cleanSettings, isSameSettings, shownName, validateWidgetSettings } from './widget-settings-form'

const SETTINGS: WidgetSettings = {
  useBotIdentity: false,
  operatorName: 'Анна',
  color: '#0F766E',
  position: 'left',
  variant: 'modal',
  greeting: ' Привет ',
  sound: true,
  notifications: false,
  autoOpen: false,
}

describe('widget-settings-form', () => {
  it('should find no errors in valid settings', () => {
    expect(validateWidgetSettings(SETTINGS)).toEqual({})
  })

  it('should allow an empty name when it is taken from the bot', () => {
    expect(validateWidgetSettings({ ...SETTINGS, useBotIdentity: true, operatorName: '' })).toEqual({})
  })

  it('should flag a too long greeting', () => {
    expect(validateWidgetSettings({ ...SETTINGS, greeting: 'я'.repeat(501) }).greeting).toBe('Не длиннее 500 знаков.')
  })

  it('should clean texts and the color case before saving', () => {
    expect(cleanSettings(SETTINGS)).toEqual({ ...SETTINGS, color: '#0f766e', greeting: 'Привет' })
  })

  it('should treat settings that differ only in spaces and case as the same', () => {
    expect(isSameSettings(SETTINGS, cleanSettings(SETTINGS))).toBe(true)
    expect(isSameSettings(SETTINGS, { ...SETTINGS, sound: false })).toBe(false)
  })

  it('should take the bot name when the own name is empty', () => {
    expect(shownName({ ...SETTINGS, operatorName: ' ' }, 'Бот')).toBe('Бот')
    expect(shownName(SETTINGS, 'Бот')).toBe('Анна')
  })
})
