import { describe, it, expect } from 'vitest';
import { envSchema } from '../env.js';

const VALID_KEY = Buffer.alloc(32, 7).toString('base64');

const BASE_ENV = {
  BOT_TOKEN: '123:abc',
  BOT_USERNAME: 'support_bot',
  SUPPORT_GROUP_ID: '-1001234567890',
  DATABASE_URL: 'postgresql://localhost/db',
  TOKEN_ENCRYPTION_KEY: VALID_KEY,
  SERVICE_BOT_TOKEN: '456:def',
  SERVICE_BOT_USERNAME: 'service_bot',
  SERVICE_OWNER_TG_IDS: '111111111',
  SUPPORT_DOMAIN: 'support.example.com',
};

function issuePaths(input: Record<string, string | undefined>): string[] {
  const result = envSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('env', () => {
  describe('envSchema', () => {
    it('should accept a complete environment', () => {
      expect(envSchema.safeParse(BASE_ENV).success).toBe(true);
    });

    it.each([
      'TOKEN_ENCRYPTION_KEY',
      'SERVICE_BOT_TOKEN',
      'SERVICE_BOT_USERNAME',
      'SERVICE_OWNER_TG_IDS',
    ])('should require %s', (name) => {
      expect(issuePaths({ ...BASE_ENV, [name]: undefined })).toContain(name);
    });

    it.each([
      ['16 bytes', Buffer.alloc(16, 1).toString('base64')],
      ['33 bytes', Buffer.alloc(33, 1).toString('base64')],
      ['not base64 at all', 'this is not a key, not base64 !!'],
      ['32 bytes with stray characters', `${VALID_KEY.slice(0, 10)}*${VALID_KEY.slice(10)}`],
      ['empty', ''],
    ])('should reject TOKEN_ENCRYPTION_KEY of %s', (_name, key) => {
      expect(issuePaths({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: key })).toEqual([
        'TOKEN_ENCRYPTION_KEY',
      ]);
    });

    it('should receive bot updates by webhook unless told otherwise', () => {
      expect(envSchema.parse(BASE_ENV).BOT_UPDATES_MODE).toBe('webhook');
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
    ])('should require SUPPORT_DOMAIN for webhook mode when it is %s', (_name, domain) => {
      expect(issuePaths({ ...BASE_ENV, SUPPORT_DOMAIN: domain })).toEqual(['SUPPORT_DOMAIN']);
    });

    it('should accept polling mode without SUPPORT_DOMAIN', () => {
      expect(
        issuePaths({ ...BASE_ENV, BOT_UPDATES_MODE: 'polling', SUPPORT_DOMAIN: undefined })
      ).toEqual([]);
    });

    it('should keep WIDGET_DOMAIN when it is set', () => {
      expect(
        envSchema.parse({ ...BASE_ENV, WIDGET_DOMAIN: 'widget.example.com' }).WIDGET_DOMAIN
      ).toBe('widget.example.com');
    });

    it('should treat an empty WIDGET_DOMAIN as not set', () => {
      expect(envSchema.parse({ ...BASE_ENV, WIDGET_DOMAIN: '' }).WIDGET_DOMAIN).toBeUndefined();
    });

    it('should reject an unknown BOT_UPDATES_MODE', () => {
      expect(issuePaths({ ...BASE_ENV, BOT_UPDATES_MODE: 'both' })).toEqual(['BOT_UPDATES_MODE']);
    });

    it('should trust one proxy in front of the app unless told otherwise', () => {
      expect(envSchema.parse(BASE_ENV).TRUST_PROXY_HOPS).toBe(1);
      expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY_HOPS: '0' }).TRUST_PROXY_HOPS).toBe(0);
      expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY_HOPS: '' }).TRUST_PROXY_HOPS).toBe(1);
    });

    it.each([
      ['negative', '-1'],
      ['a fraction', '1.5'],
      ['not a number', 'yes'],
    ])('should reject TRUST_PROXY_HOPS that is %s', (_name, hops) => {
      expect(issuePaths({ ...BASE_ENV, TRUST_PROXY_HOPS: hops })).toEqual(['TRUST_PROXY_HOPS']);
    });

    it('should parse SERVICE_OWNER_TG_IDS into a list of bigint', () => {
      const result = envSchema.parse({
        ...BASE_ENV,
        SERVICE_OWNER_TG_IDS: ' 111111111, 9007199254740993 ,',
      });

      expect(result.SERVICE_OWNER_TG_IDS).toEqual([111111111n, 9007199254740993n]);
    });

    it.each([
      ['empty', ''],
      ['only commas', ' , ,'],
      ['a username', '111111111,@owner'],
      ['a negative number', '-111111111'],
      ['a fraction', '1.5'],
    ])('should reject SERVICE_OWNER_TG_IDS that is %s', (_name, ids) => {
      expect(issuePaths({ ...BASE_ENV, SERVICE_OWNER_TG_IDS: ids })).toEqual([
        'SERVICE_OWNER_TG_IDS',
      ]);
    });
  });
});
