import { describe, it, expect, vi } from 'vitest';

// Разбор аргументов в базу не ходит; заглушка не даёт случайно уйти в настоящую
vi.mock('../../db/client.js', () => ({ prisma: {} }));

import {
  parseBotIdFromToken,
  parseEnvToProjectArgs,
  parseWantedDomains,
} from '../env-to-project.js';

describe('env-to-project', () => {
  describe('parseEnvToProjectArgs', () => {
    it('should default to no owner and no force', () => {
      expect(parseEnvToProjectArgs([])).toEqual({ force: false });
    });

    it.each([
      [['--owner-tg-id=123456789'], 123456789n],
      [['--owner-tg-id', '123456789'], 123456789n],
      [['--', '--owner-tg-id=42'], 42n],
    ])('should read the owner id from %j', (argv, expected) => {
      expect(parseEnvToProjectArgs(argv).ownerTgUserId).toBe(expected);
    });

    it('should read --force', () => {
      expect(parseEnvToProjectArgs(['--force', '--owner-tg-id=1'])).toEqual({
        force: true,
        ownerTgUserId: 1n,
      });
    });

    it.each([['--owner-tg-id=@owner'], ['--owner-tg-id=-5'], ['--owner-tg-id']])(
      'should refuse a bad owner id in %s',
      (arg) => {
        expect(() => parseEnvToProjectArgs([arg])).toThrow('--owner-tg-id must be');
      }
    );

    it('should refuse an unknown argument', () => {
      expect(() => parseEnvToProjectArgs(['--forse'])).toThrow('Unknown argument');
    });
  });

  describe('parseWantedDomains', () => {
    it('should normalize and deduplicate domains and turn * into any origin', () => {
      expect(
        parseWantedDomains(' Example.org, https://example.org/, *, сервер-для-1с.рф ')
      ).toEqual({
        domains: ['example.org', 'xn----1-eddldb4czbcgk3p.xn--p1ai'],
        allowAnyOrigin: true,
        skipped: [],
      });
    });

    it('should keep entries without a domain as written instead of failing', () => {
      expect(parseWantedDomains('dellshop.ru, https://, :8080, https://*, newsite.ru')).toEqual({
        domains: ['dellshop.ru', 'newsite.ru'],
        allowAnyOrigin: false,
        skipped: ['https://', ':8080', 'https://*'],
      });
    });

    it.each([[undefined], [''], [' , ']])('should return nothing for %j', (value) => {
      expect(parseWantedDomains(value)).toEqual({
        domains: [],
        allowAnyOrigin: false,
        skipped: [],
      });
    });
  });

  describe('parseBotIdFromToken', () => {
    it('should take the bot id from the part before the colon', () => {
      expect(parseBotIdFromToken('7123456789:AAH-secret_part')).toBe(7123456789n);
    });

    it.each(['', 'test-token', ':AAHsecret', '7123456789:', '7123456789:secret with space'])(
      'should refuse "%s" without echoing it',
      (token) => {
        let message = '';
        try {
          parseBotIdFromToken(token);
        } catch (error) {
          message = error instanceof Error ? error.message : '';
        }

        expect(message).toContain('BOT_TOKEN does not look like');
        if (token) {
          expect(message).not.toContain(token);
        }
      }
    );
  });
});
