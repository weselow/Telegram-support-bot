import { describe, expect, it } from 'vitest'
import { customCaption, groupTexts, unknownPlaceholders } from './service-texts'

describe('service-texts', () => {
  describe('unknownPlaceholders', () => {
    it('should list placeholders that are not known, once each', () => {
      expect(unknownPlaceholders('Привет, {name}! {imya} {imya} {} {service}')).toEqual(['imya', ''])
    })

    it('should accept a text with known placeholders only', () => {
      expect(unknownPlaceholders('{name} {site} {phone} {days} {service} {help}')).toEqual([])
    })
  })

  describe('customCaption', () => {
    it.each([
      [0, 'везде по умолчанию'],
      [1, 'свой текст у 1 проекта из 30'],
      [2, 'свой текст у 2 проектов из 30'],
      [11, 'свой текст у 11 проектов из 30'],
      [21, 'свой текст у 21 проекта из 30'],
    ])('should describe %i projects', (count, caption) => {
      expect(customCaption(count, 30)).toBe(caption)
    })
  })

  describe('groupTexts', () => {
    it('should put texts into groups and unknown keys into the last group', () => {
      const text = (key: string) => ({ key, text: key, defaultText: key, customProjects: 0 })

      const groups = groupTexts([text('welcome'), text('new.key')])

      expect(groups.map((group) => group.title)).toEqual(['Приветствие', 'Другие тексты'])
      expect(groups[0]?.items[0]).toMatchObject({ key: 'welcome', label: 'В Telegram' })
      expect(groups[1]?.items[0]).toMatchObject({ key: 'new.key', label: 'new.key' })
    })
  })
})
