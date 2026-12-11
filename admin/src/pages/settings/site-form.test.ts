import { describe, expect, it } from 'vitest'
import type { SiteSettings } from '../../api/site-settings'
import {
  DOMAINS_MAX,
  NAME_ERROR,
  SERVER_INVALID_DOMAIN_LINES,
  addressErrorLines,
  changeText,
  domainSignalText,
  draftOf,
  isSameDraft,
  nameProblem,
  siteFormOf,
  siteHostOf,
  snippetLine,
} from './site-form'

const MINUTE = 60_000
const NOW = new Date('2026-12-11T09:00:00Z')

/** Отметка столько времени назад, как сейчас — NOW */
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

const view: SiteSettings = {
  name: 'Мебель Дом',
  domains: [
    { domain: 'mebel-dom.example', lastSeenAt: ago(2 * MINUTE) },
    { domain: 'www.mebel-dom.example', lastSeenAt: null },
  ],
  publicKey: 'pk_7f3a00000000000000000000000000aa',
  scriptUrl: 'https://chat.example/chat-widget/chat-widget.js',
  deletable: true,
  project: {
    id: 5,
    name: 'Мебель Дом',
    domain: 'mebel-dom.example',
    connection: null,
    openTickets: 0,
    deletable: true,
  },
}

describe('site-form', () => {
  describe('draftOf', () => {
    it('should take the name and the domains without their signal', () => {
      expect(draftOf(view)).toEqual({ name: 'Мебель Дом', domains: ['mebel-dom.example', 'www.mebel-dom.example'] })
    })
  })

  describe('siteFormOf', () => {
    it('should trim the name and keep the domains in their order', () => {
      expect(siteFormOf({ name: '  Мебель Дом  ', domains: ['b.example', 'a.example'] })).toEqual({
        name: 'Мебель Дом',
        domains: ['b.example', 'a.example'],
      })
    })
  })

  describe('isSameDraft', () => {
    const draft = { name: 'Мебель Дом', domains: ['a.example', 'b.example'] }

    it('should not see a change in the same draft in another order of fields', () => {
      expect(isSameDraft(draft, { domains: ['a.example', 'b.example'], name: 'Мебель Дом' })).toBe(true)
    })

    it.each([
      ['another name', { ...draft, name: 'Кухни' }],
      ['an extra domain', { ...draft, domains: ['a.example', 'b.example', 'c.example'] }],
      ['another order of domains', { ...draft, domains: ['b.example', 'a.example'] }],
    ])('should see the change in %s', (_name, other) => {
      expect(isSameDraft(draft, other)).toBe(false)
    })
  })

  describe('nameProblem', () => {
    it('should pass a name of 1 to 100 signs', () => {
      expect(nameProblem('А')).toBeNull()
      expect(nameProblem('А'.repeat(100))).toBeNull()
    })

    it('should count a sign, not a half of it, as the server does', () => {
      // 60 смайликов — 60 знаков и 120 единиц текста
      expect(nameProblem('😀'.repeat(60))).toBeNull()
    })

    it.each([
      ['an empty', '   '],
      ['a too long', 'А'.repeat(101)],
    ])('should refuse %s name', (_name, name) => {
      expect(nameProblem(name)).toBe(NAME_ERROR)
    })
  })

  describe('siteHostOf', () => {
    it.each([
      ['shop.mebel-dom.example', 'shop.mebel-dom.example'],
      ['https://shop.mebel-dom.example/catalog?utm=1', 'shop.mebel-dom.example'],
      [' mebel-dom.example:8080 ', 'mebel-dom.example'],
      ['Мебель-Дом.рф', 'Мебель-Дом.рф'],
    ])('should leave only the host of %s', (entry, host) => {
      expect(siteHostOf(entry)).toBe(host)
    })
  })

  describe('addressErrorLines', () => {
    it('should give the rule and the instruction from the mockup', () => {
      expect(addressErrorLines(' https://мебель дом/каталог ')).toEqual([
        '«https://мебель дом/каталог» не похоже на адрес сайта: в нём пробел и путь к странице.',
        'Чат открывается только на доменах из этого списка — с неточным адресом он на сайте не появится.',
        'Что сделать: введите только домен, без «https://» и без страниц. Например: shop.mebel-dom.example.',
      ])
    })

    it.each([
      ['мебель дом сайт', ': в нём пробел'],
      ['site.example/catalog', ': в нём путь к странице'],
      ['localhost', ''],
    ])('should point at what is wrong with %s', (entry, problem) => {
      expect(addressErrorLines(entry)[0]).toBe(`«${entry}» не похоже на адрес сайта${problem}.`)
    })
  })

  describe('SERVER_INVALID_DOMAIN_LINES', () => {
    it('should give the same rule and instruction as the check at the field', () => {
      expect(SERVER_INVALID_DOMAIN_LINES.slice(1)).toEqual(addressErrorLines('localhost').slice(1))
      expect(SERVER_INVALID_DOMAIN_LINES[0]).toBe('Один из адресов в списке не похож на адрес сайта.')
    })
  })

  describe('snippetLine', () => {
    it('should give the script address and the key of the project in one line', () => {
      expect(snippetLine(view)).toBe(
        '<script src="https://chat.example/chat-widget/chat-widget.js" data-key="pk_7f3a00000000000000000000000000aa" async></script>',
      )
    })
  })

  describe('domainSignalText', () => {
    it('should say the widget was never opened without the mark', () => {
      expect(domainSignalText(null, NOW)).toBe('виджет здесь ещё не открывали')
    })

    it('should say the widget was never opened when the mark cannot be read', () => {
      expect(domainSignalText('not a date', NOW)).toBe('виджет здесь ещё не открывали')
    })

    it.each([
      [0, 'виджет на связи, был только что'],
      [59_000, 'виджет на связи, был только что'],
      [2 * MINUTE, 'виджет на связи, был 2 мин назад'],
      [60 * MINUTE, 'виджет на связи, был 1 ч назад'],
      [65 * MINUTE, 'виджет на связи, был 1 ч 5 мин назад'],
      [26 * 60 * MINUTE, 'виджет на связи, был 1 дн 2 ч назад'],
      [3 * 24 * 60 * MINUTE, 'виджет на связи, был 3 дн назад'],
    ])('should count %i ms back as «%s»', (ms, text) => {
      expect(domainSignalText(ago(ms), NOW)).toBe(text)
    })

    it('should treat a mark from the future as just now', () => {
      expect(domainSignalText(ago(-5 * MINUTE), NOW)).toBe('виджет на связи, был только что')
    })
  })

  describe('changeText', () => {
    const before = { name: 'Мебель Дом', domains: ['mebel-dom.example', 'www.mebel-dom.example'] }

    it('should name the new name', () => {
      expect(changeText(before, { ...before, name: 'Кухни и диваны' })).toBe(
        'Название проекта изменено: теперь «Кухни и диваны».',
      )
    })

    it('should name the added domain and how soon the chat starts on it', () => {
      expect(changeText(before, { ...before, domains: ['mebel-dom.example', 'www.mebel-dom.example', 'shop.mebel-dom.example'] })).toBe(
        'Домен shop.mebel-dom.example добавлен. Чат заработает на нём в течение минуты после того, как вы вставите туда код.',
      )
    })

    it('should name every added domain', () => {
      expect(changeText(before, { ...before, domains: ['mebel-dom.example', 'www.mebel-dom.example', 'a.example', 'b.example'] })).toBe(
        'Домены a.example, b.example добавлены. Чат заработает на них в течение минуты после того, как вы вставите туда код.',
      )
    })

    it('should name the removed domain and how soon the chat stops there', () => {
      expect(changeText(before, { ...before, domains: ['www.mebel-dom.example'] })).toBe(
        'Домен mebel-dom.example убран. Чат на нём перестанет открываться в течение минуты.',
      )
    })

    it('should name every removed domain', () => {
      const three = { ...before, domains: [...before.domains, 'shop.mebel-dom.example'] }

      expect(changeText(three, { ...three, domains: ['mebel-dom.example'] })).toBe(
        'Домены www.mebel-dom.example, shop.mebel-dom.example убраны. Чат на них перестанет открываться в течение минуты.',
      )
    })

    it('should name the name and the domains in one text', () => {
      expect(changeText(before, { name: 'Кухни', domains: ['www.mebel-dom.example', 'shop.mebel-dom.example'] })).toBe(
        'Название проекта изменено: теперь «Кухни». Домен shop.mebel-dom.example добавлен. Чат заработает на нём в течение минуты после того, как вы вставите туда код. Домен mebel-dom.example убран. Чат на нём перестанет открываться в течение минуты.',
      )
    })

    it('should say nothing changed when only the spaces around the name differ', () => {
      expect(changeText(before, { name: ' Мебель Дом ', domains: [...before.domains] })).toBe('Изменений нет.')
    })
  })

  describe('DOMAINS_MAX', () => {
    it('should be the same limit as on the server (SITE_DOMAINS_MAX)', () => {
      expect(DOMAINS_MAX).toBe(20)
    })
  })
})
