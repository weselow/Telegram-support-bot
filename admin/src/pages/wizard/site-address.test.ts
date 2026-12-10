import { describe, expect, it } from 'vitest'
import { isSiteAddress } from './site-address'

describe('site-address', () => {
  describe('isSiteAddress', () => {
    it.each([
      'mebel-dom.example',
      'www.mebel-dom.example',
      'https://Mebel-Dom.example/catalog',
      'https://mebel-dom.example?utm=1',
      'mebel-dom.example:8080',
      'мебель-дом.рф',
      'https://Сервер-для-1с.рф/',
      'xn----1-eddldb4czbcgk3p.xn--p1ai',
    ])('should take %s', (entry) => {
      expect(isSiteAddress(entry)).toBe(true)
    })

    it.each([
      'мебель дом сайт',
      'localhost',
      '',
      '   ',
      '192.168.0.1',
      'my_site.example',
      'owner@site.example',
      'site..example',
      `${'a'.repeat(64)}.example`,
    ])('should refuse %j', (entry) => {
      expect(isSiteAddress(entry)).toBe(false)
    })
  })
})
