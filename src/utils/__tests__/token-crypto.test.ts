import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decryptToken, encryptToken } from '../token-crypto.js';

const KEY = randomBytes(32).toString('base64');
const OTHER_KEY = randomBytes(32).toString('base64');
const TOKEN = '7123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const CONTEXT = 'telegram_connection:1';
const STORED_FORMAT = /^v1:[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*$/;

/** Подменяет одну часть сохранённой строки, остальные оставляет как были */
function replacePart(stored: string, index: number, value: string): string {
  const parts = stored.split(':');
  parts[index] = value;
  return parts.join(':');
}

describe('token-crypto', () => {
  describe('encryptToken', () => {
    it('should store the token as v1:iv:tag:ciphertext without the plain token inside', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(stored).toMatch(STORED_FORMAT);
      expect(stored).not.toContain(TOKEN);
      expect(stored).not.toContain('AAHxxxx');
    });

    it('should use a fresh 12 byte iv and a 16 byte tag every time', () => {
      const first = encryptToken(TOKEN, CONTEXT, KEY).split(':');
      const second = encryptToken(TOKEN, CONTEXT, KEY).split(':');

      expect(Buffer.from(first[1] ?? '', 'base64')).toHaveLength(12);
      expect(Buffer.from(first[2] ?? '', 'base64')).toHaveLength(16);
      expect(first[1]).not.toBe(second[1]);
      expect(first[3]).not.toBe(second[3]);
    });

    it('should refuse an empty token', () => {
      expect(() => encryptToken('', CONTEXT, KEY)).toThrow('empty');
    });

    it('should refuse an empty context', () => {
      expect(() => encryptToken(TOKEN, '', KEY)).toThrow('context');
    });

    it('should refuse a key that is not 32 bytes', () => {
      expect(() => encryptToken(TOKEN, CONTEXT, randomBytes(16).toString('base64'))).toThrow(
        'TOKEN_ENCRYPTION_KEY'
      );
    });

    it('should use TOKEN_ENCRYPTION_KEY from the environment by default', () => {
      const stored = encryptToken(TOKEN, CONTEXT);

      expect(decryptToken(stored, CONTEXT)).toBe(TOKEN);
      expect(() => decryptToken(stored, CONTEXT, OTHER_KEY)).toThrow();
    });
  });

  describe('decryptToken', () => {
    it('should return the original token', () => {
      expect(decryptToken(encryptToken(TOKEN, CONTEXT, KEY), CONTEXT, KEY)).toBe(TOKEN);
    });

    it('should keep non ascii text intact', () => {
      expect(decryptToken(encryptToken('токен-ключ', CONTEXT, KEY), CONTEXT, KEY)).toBe(
        'токен-ключ'
      );
    });

    it('should throw with a wrong key', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(() => decryptToken(stored, CONTEXT, OTHER_KEY)).toThrow('wrong key or damaged value');
    });

    it('should throw under another context, so a token moved to another record stays unreadable', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(() => decryptToken(stored, 'telegram_connection:2', KEY)).toThrow(
        'wrong key or damaged value'
      );
    });

    it('should refuse an empty context', () => {
      expect(() => decryptToken(encryptToken(TOKEN, CONTEXT, KEY), '', KEY)).toThrow('context');
    });

    it('should throw when the ciphertext was changed', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);
      const ciphertext = Buffer.from(stored.split(':')[3] ?? '', 'base64');
      ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;

      expect(() =>
        decryptToken(replacePart(stored, 3, ciphertext.toString('base64')), CONTEXT, KEY)
      ).toThrow('wrong key or damaged value');
    });

    it('should throw when the tag was changed', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(() =>
        decryptToken(replacePart(stored, 2, randomBytes(16).toString('base64')), CONTEXT, KEY)
      ).toThrow('wrong key or damaged value');
    });

    it('should throw on a short tag instead of checking fewer bytes', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);
      const shortTag = Buffer.from(stored.split(':')[2] ?? '', 'base64').subarray(0, 4);

      expect(() =>
        decryptToken(replacePart(stored, 2, shortTag.toString('base64')), CONTEXT, KEY)
      ).toThrow('damaged');
    });

    it('should throw on an iv of the wrong length', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(() =>
        decryptToken(replacePart(stored, 1, randomBytes(16).toString('base64')), CONTEXT, KEY)
      ).toThrow('damaged');
    });

    it('should throw on an unknown format version', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      expect(() => decryptToken(replacePart(stored, 0, 'v2'), CONTEXT, KEY)).toThrow('format');
    });

    it.each([
      ['an empty string', ''],
      ['a plain token', TOKEN],
      ['too few parts', 'v1:abc:def'],
      ['not base64', 'v1:!!!!:????:####'],
      ['an empty ciphertext', 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:'],
    ])('should throw on %s', (_name, stored) => {
      expect(() => decryptToken(stored, CONTEXT, KEY)).toThrow();
    });

    it('should not put the key, the token or the stored value into the error', () => {
      const stored = encryptToken(TOKEN, CONTEXT, KEY);

      let message = '';
      try {
        decryptToken(stored, CONTEXT, OTHER_KEY);
      } catch (error) {
        message = error instanceof Error ? `${error.message} ${String(error.cause)}` : '';
      }

      expect(message).not.toBe('');
      expect(message).not.toContain(KEY);
      expect(message).not.toContain(OTHER_KEY);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain(stored);
    });
  });
});
