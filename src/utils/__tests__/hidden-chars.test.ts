import { describe, it, expect } from 'vitest';
import { hasHiddenChars } from '../hidden-chars.js';

const HIDDEN = [
  ['U+0000', '\u0000'],
  ['U+0007', '\u0007'],
  ['U+007F', '\u007f'],
  ['U+0085', '\u0085'],
  ['U+00AD', '\u00ad'],
  ['U+200B', '\u200b'],
  ['U+200E', '\u200e'],
  ['U+202E', '\u202e'],
  ['U+2066', '\u2066'],
  ['U+FEFF', '\ufeff'],
  ['U+2028', '\u2028'],
  ['U+2029', '\u2029'],
];

describe('hidden-chars', () => {
  describe('hasHiddenChars', () => {
    it.each(HIDDEN)('should find %s in a single line', (_name, char) => {
      expect(hasHiddenChars(`ab${char}cd.example`)).toBe(true);
    });

    it.each(HIDDEN)('should find %s in a multiline text', (_name, char) => {
      expect(hasHiddenChars(`строка\nab${char}cd`, { multiline: true })).toBe(true);
    });

    it('should accept plain text, Cyrillic and emoji', () => {
      expect(hasHiddenChars('мебель-дом.рф — кухни 👍')).toBe(false);
    });

    it('should refuse line breaks in a single line', () => {
      expect(hasHiddenChars('a\nb')).toBe(true);
      expect(hasHiddenChars('a\tb')).toBe(true);
    });

    it('should allow line breaks and tabs in a multiline text', () => {
      expect(hasHiddenChars('строка один\r\nстрока\tдва', { multiline: true })).toBe(false);
    });
  });
});
