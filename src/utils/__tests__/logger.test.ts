import { describe, it, expect, vi, afterEach } from 'vitest';
import pino from 'pino';
import { HttpError } from 'grammy';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'info' },
}));

import { logger } from '../logger.js';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';

/** Что логгер записал бы в поток вывода */
function captureOutput(): string[] {
  const stream = (logger as unknown as Record<symbol, { write: (line: string) => unknown }>)[
    pino.symbols.streamSym
  ];
  const lines: string[] = [];
  vi.spyOn(stream as { write: (line: string) => unknown }, 'write').mockImplementation(
    (line: string) => {
      lines.push(line);
      return true;
    }
  );
  return lines;
}

function grammyNetworkError(): HttpError {
  const fetchFailure = Object.assign(new Error('placeholder'), {
    message: `request to https://api.telegram.org/bot${TOKEN}/getWebhookInfo failed, reason: connect ECONNREFUSED`,
    type: 'system',
    code: 'ECONNREFUSED',
  });
  return new HttpError("Network request for 'getWebhookInfo' failed!", fetchFailure);
}

describe('logger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['error', 'err'])('should not write the bot token of a grammy error under %s', (key) => {
    const lines = captureOutput();

    logger.error({ projectId: 1, [key]: grammyNetworkError() }, 'Could not set webhook');

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(TOKEN);
    expect(lines[0]).toContain('bot[redacted]/getWebhookInfo');
    expect(lines[0]).toContain("Network request for 'getWebhookInfo' failed!");
    expect(lines[0]).toContain('ECONNREFUSED');
  });

  it('should not write a bot token from an error message string', () => {
    const lines = captureOutput();

    logger.warn({ error: `call https://api.telegram.org/bot${TOKEN}/getMe failed` }, 'oops');

    expect(lines[0]).not.toContain(TOKEN);
  });
});
