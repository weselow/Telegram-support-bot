import { describe, it, expect } from 'vitest';
import { normalizeDomain, toAsciiHost, toProjectDomain, toUnicodeHost } from '../domain.js';

describe('domain', () => {
  describe('normalizeDomain', () => {
    it.each([
      ['a bare domain', 'example.org', 'example.org'],
      ['upper case', 'Shop.Example.ORG', 'shop.example.org'],
      ['spaces around', '  example.org  ', 'example.org'],
      ['a scheme and a trailing slash', 'https://example.org/', 'example.org'],
      ['a path', 'http://example.org/page?x=1', 'example.org'],
      ['a port', 'example.org:8080', 'example.org'],
      ['a cyrillic domain', 'сервер-для-1с.рф', 'xn----1-eddldb4czbcgk3p.xn--p1ai'],
      [
        'a cyrillic domain with a scheme',
        'https://Сервер-для-1с.рф/',
        'xn----1-eddldb4czbcgk3p.xn--p1ai',
      ],
      ['a punycode domain', 'xn----1-eddldb4czbcgk3p.xn--p1ai', 'xn----1-eddldb4czbcgk3p.xn--p1ai'],
      ['an IP address', '192.168.1.10', '192.168.1.10'],
    ])('should handle %s', (_name, entry, expected) => {
      expect(normalizeDomain(entry)).toBe(expected);
    });

    it.each([
      ['empty', ''],
      ['only spaces', '   '],
    ])('should return an empty string for %s', (_name, entry) => {
      expect(normalizeDomain(entry)).toBe('');
    });
  });

  describe('toProjectDomain', () => {
    it('should return the normalized domain', () => {
      expect(toProjectDomain(' https://Сервер-для-1с.рф/ ')).toBe(
        'xn----1-eddldb4czbcgk3p.xn--p1ai'
      );
    });

    it.each([
      ['empty', ''],
      ['a scheme only', 'https://'],
      ['a port only', ':8080'],
      ['the * entry', '*'],
      ['the * entry with a scheme', 'https://*'],
    ])('should return null for %s', (_name, entry) => {
      expect(toProjectDomain(entry)).toBeNull();
    });
  });

  describe('toUnicodeHost', () => {
    it.each([
      ['punycode back in cyrillic', 'xn----1-eddldb4czbcgk3p.xn--p1ai', 'сервер-для-1с.рф'],
      ['an ascii domain as is', 'example.org', 'example.org'],
      ['not a domain as written', 'мебель дом', 'мебель дом'],
    ])('should give %s', (_name, host, expected) => {
      expect(toUnicodeHost(host)).toBe(expected);
    });
  });

  describe('toAsciiHost', () => {
    it('should bring a cyrillic host to the form a browser sends', () => {
      expect(toAsciiHost('сервер-для-1с.рф')).toBe('xn----1-eddldb4czbcgk3p.xn--p1ai');
    });

    it('should lower case a host that is not a valid domain instead of dropping it', () => {
      expect(toAsciiHost('Bad_Host!')).toBe('bad_host!');
    });
  });
});
