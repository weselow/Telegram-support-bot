import { describe, it, expect } from 'vitest';
import { inspect } from 'node:util';
import { HttpError } from 'grammy';
import { redactBotTokens, redactSecrets, serializeError } from '../redact.js';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';

function fetchFailure(): Error {
  return Object.assign(new Error('placeholder'), {
    message: `request to https://api.telegram.org/bot${TOKEN}/getMe failed, reason: connect ECONNREFUSED`,
    type: 'system',
    code: 'ECONNREFUSED',
  });
}

describe('redact', () => {
  describe('redactBotTokens', () => {
    it('should hide the signature of a media address and keep the rest', () => {
      const sig = 'qqqqqqqqqqqqqqqqqqqqA1_-zzzzzzzzzzzzzzzzzzz';

      expect(redactBotTokens(`GET /api/media/AgAD?p=3&e=1765500000&s=${sig} failed`)).toBe(
        'GET /api/media/AgAD?p=3&e=1765500000&s=[redacted] failed'
      );
      expect(redactBotTokens(`s=${sig}&p=3`)).toBe('s=[redacted]&p=3');
    });

    it('should not touch a short s parameter', () => {
      expect(redactBotTokens('/search?s=hello')).toBe('/search?s=hello');
    });

    it('should hide the token in a Bot API address and keep the rest', () => {
      const text = `request to https://api.telegram.org/bot${TOKEN}/getMe failed`;

      expect(redactBotTokens(text)).toBe(
        'request to https://api.telegram.org/bot[redacted]/getMe failed'
      );
    });

    it('should hide a short token in a Bot API address', () => {
      expect(redactBotTokens('http://127.0.0.1:9/bot123:abc/getWebhookInfo')).toBe(
        'http://127.0.0.1:9/bot[redacted]/getWebhookInfo'
      );
    });

    it('should hide a bare token', () => {
      expect(redactBotTokens(`token is ${TOKEN}.`)).toBe('token is [redacted].');
    });

    it('should hide a bare token after punctuation and at the end of the text', () => {
      expect(redactBotTokens(`BOT_TOKEN=${TOKEN}`)).toBe('BOT_TOKEN=[redacted]');
      expect(redactBotTokens(`"${TOKEN}"`)).toBe('"[redacted]"');
    });

    it('should hide a token glued to "bot" without a slash', () => {
      expect(redactBotTokens(`url bot${TOKEN} failed`)).toBe('url bot[redacted] failed');
    });

    it.each([
      [
        'an encoded slash',
        `https%3A%2F%2Fapi.telegram.org%2Fbot${TOKEN}%2FgetMe`,
        'https%3A%2F%2Fapi.telegram.org%2Fbot[redacted]%2FgetMe',
      ],
      [
        'a lowercase encoded slash',
        `api.telegram.org%2fbot${TOKEN}%2fgetMe`,
        'api.telegram.org%2fbot[redacted]%2fgetMe',
      ],
      [
        'an encoded colon',
        `https://api.telegram.org/bot${TOKEN.replace(':', '%3A')}/getMe`,
        'https://api.telegram.org/bot[redacted]/getMe',
      ],
    ])('should hide the token in an address with %s', (_name, text, expected) => {
      expect(redactBotTokens(text)).toBe(expected);
    });

    it.each([
      ['a sha256 digest', `sha256:${'e3b0c44298fc1c149afbf4c8996fb924'.repeat(2)}`],
      ['a number and a uuid', 'ticket 7:550e8400-e29b-41d4-a716-446655440000'],
      ['a long id and a uuid', 'ticket 1234567:550e8400-e29b-41d4-a716-446655440000'],
      ['a short prefix and 35 letters', `v1:${'a'.repeat(35)}`],
      ['digits glued to a word', `build42123456:${'B'.repeat(35)}`],
      ['a token-like part longer than a token', `123456789:${'C'.repeat(40)}`],
    ])('should leave %s alone', (_name, text) => {
      expect(redactBotTokens(text)).toBe(text);
    });

    it('should leave ordinary text alone', () => {
      const text = 'at 12:30 the bot answered https://example.com/bots/help 1:2';

      expect(redactBotTokens(text)).toBe(text);
    });
  });

  describe('serializeError', () => {
    it('should keep the error readable without the token anywhere inside', () => {
      const error = new HttpError("Network request for 'getMe' failed!", fetchFailure());

      const serialized = serializeError(error) as Record<string, unknown>;

      expect(serialized).toMatchObject({
        type: 'HttpError',
        message: "Network request for 'getMe' failed!",
        error: { code: 'ECONNREFUSED', type: 'system' },
      });
      expect(typeof serialized.stack).toBe('string');
      expect(inspect(serialized, { depth: 20 })).not.toContain(TOKEN);
      expect(JSON.stringify(serialized)).toContain('bot[redacted]/getMe');
    });

    it.each(['secret', 'secretToken', 'webhookSecret', 'secret_token'])(
      'should hide the value of a field named %s',
      (key) => {
        const text = JSON.stringify(redactSecrets({ connection: { [key]: 'wh-secret-value' } }));

        expect(text).not.toContain('wh-secret-value');
        expect(text).toContain(`"${key}":"[redacted]"`);
      }
    );

    it('should clean the cause, the stack and fields named token', () => {
      const cause = new Error(`call with ${TOKEN} failed`);
      const error = new Error('outer', { cause });
      Object.assign(error, { api: { token: 'short-but-secret' } });

      const text = JSON.stringify(serializeError(error));

      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('short-but-secret');
      expect(text).toContain('call with [redacted] failed');
    });

    it('should survive a cycle', () => {
      const error = new Error('loop') as Error & { self?: unknown };
      error.self = error;

      expect(() => JSON.stringify(serializeError(error))).not.toThrow();
    });

    it('should clean a string and pass a number through', () => {
      expect(serializeError(`bad ${TOKEN}`)).toBe('bad [redacted]');
      expect(serializeError(42)).toBe(42);
    });
  });

  describe('redactSecrets', () => {
    it('should clean every string of a nested object and keep its shape', () => {
      const event = {
        message: `failed for ${TOKEN}`,
        exception: { values: [{ type: 'HttpError', value: `https://x/bot${TOKEN}/getMe` }] },
        breadcrumbs: [{ data: { url: `https://api.telegram.org/bot${TOKEN}/sendMessage` } }],
        timestamp: 1765350000,
      };

      const cleaned = redactSecrets(event);

      expect(JSON.stringify(cleaned)).not.toContain(TOKEN);
      expect(cleaned.timestamp).toBe(1765350000);
      expect(cleaned.exception.values[0]?.type).toBe('HttpError');
      expect(cleaned.breadcrumbs[0]?.data.url).toBe(
        'https://api.telegram.org/bot[redacted]/sendMessage'
      );
    });
  });
});
