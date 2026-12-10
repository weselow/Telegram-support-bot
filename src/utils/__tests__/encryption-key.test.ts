import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decodeEncryptionKey, decodeStrictBase64 } from '../encryption-key.js';

describe('encryption-key', () => {
  describe('decodeStrictBase64', () => {
    it('should decode canonical base64', () => {
      expect(decodeStrictBase64('AQID')).toEqual(Buffer.from([1, 2, 3]));
    });

    it.each([
      ['an empty string', ''],
      ['foreign characters', 'AQ!ID'],
      ['missing padding', 'AQIDBA'],
    ])('should return null for %s', (_name, value) => {
      expect(decodeStrictBase64(value)).toBeNull();
    });
  });

  describe('decodeEncryptionKey', () => {
    it('should accept 32 bytes in base64', () => {
      const key = randomBytes(32);

      expect(decodeEncryptionKey(key.toString('base64'))).toEqual(key);
    });

    it.each([
      ['16 bytes', randomBytes(16).toString('base64')],
      ['33 bytes', randomBytes(33).toString('base64')],
      [
        'a key with a typo inside',
        `${randomBytes(32).toString('base64').slice(0, 20)}!${randomBytes(32).toString('base64').slice(21)}`,
      ],
    ])('should return null for %s', (_name, value) => {
      expect(decodeEncryptionKey(value)).toBeNull();
    });
  });
});
