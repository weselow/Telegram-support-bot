import { describe, it, expect } from 'vitest';
import { MEDIA_URL_TTL_SECONDS, signMediaPath, verifyMediaUrl } from '../media-url.js';

const FILE_ID = 'AgACAgIAAxkBAAIBc2Zfile';
const NOW = Date.parse('2026-12-11T10:00:00Z');

/** Поля подписанного адреса: номер проекта, срок и подпись из строки запроса */
function parse(path: string) {
  const url = new URL(path, 'https://support.example');
  return {
    fileId: decodeURIComponent(url.pathname.replace('/api/media/', '')),
    projectId: url.searchParams.get('p') ?? '',
    expires: url.searchParams.get('e') ?? '',
    signature: url.searchParams.get('s') ?? '',
  };
}

describe('media-url', () => {
  describe('signMediaPath', () => {
    it('should build a path of the file with project, expiry and signature', () => {
      const path = signMediaPath(FILE_ID, 7, NOW);

      expect(path).toMatch(/^\/api\/media\/AgACAgIAAxkBAAIBc2Zfile\?p=7&e=\d+&s=[\w-]{43}$/);
      expect(Number(parse(path).expires)).toBe(NOW / 1000 + MEDIA_URL_TTL_SECONDS);
    });
  });

  describe('verifyMediaUrl', () => {
    it('should accept the signed path before its expiry and give its project', () => {
      const fields = parse(signMediaPath(FILE_ID, 7, NOW));

      expect(verifyMediaUrl(fields, NOW + 1000)).toBe(7);
    });

    it('should refuse the path after its expiry', () => {
      const fields = parse(signMediaPath(FILE_ID, 7, NOW));

      expect(verifyMediaUrl(fields, NOW + (MEDIA_URL_TTL_SECONDS + 1) * 1000)).toBeNull();
    });

    it('should refuse the signature with another project, file or expiry', () => {
      const fields = parse(signMediaPath(FILE_ID, 7, NOW));

      expect(verifyMediaUrl({ ...fields, projectId: '8' }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, fileId: 'AgACAgIAAxkBAAIBc2Zother' }, NOW)).toBeNull();
      expect(
        verifyMediaUrl({ ...fields, expires: String(Number(fields.expires) + 3600) }, NOW)
      ).toBeNull();
    });

    it('should refuse a forged or malformed signature without throwing', () => {
      const fields = parse(signMediaPath(FILE_ID, 7, NOW));
      const forged = (fields.signature.startsWith('A') ? 'B' : 'A') + fields.signature.slice(1);

      expect(verifyMediaUrl({ ...fields, signature: forged }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, signature: 'short' }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, signature: '' }, NOW)).toBeNull();
    });

    it('should refuse a malformed project number or expiry', () => {
      const fields = parse(signMediaPath(FILE_ID, 7, NOW));

      expect(verifyMediaUrl({ ...fields, projectId: '07' }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, projectId: undefined }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, expires: '1e12' }, NOW)).toBeNull();
      expect(verifyMediaUrl({ ...fields, expires: ['1', '2'] }, NOW)).toBeNull();
    });
  });
});
