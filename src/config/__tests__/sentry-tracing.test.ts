import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Sentry from '@sentry/node';
import type { SpanJSON } from '@sentry/core';
import type { Api } from 'grammy';

/*
 * Настоящий Sentry SDK с трассировкой: адрес приёма — закрытый порт, конверты
 * перехватываются до отправки. grammy загружается после Sentry.init, иначе
 * исходящие запросы не попадут в трассировку — как и в приложении, где
 * sentry.ts грузится первым.
 */
vi.mock('../env.js', () => ({
  env: { SENTRY_DSN: 'http://public@127.0.0.1:9/1', NODE_ENV: 'test' },
}));

await import('../sentry.js');
const { Api: GrammyApi } = await import('grammy');

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const WEBHOOK_TRANSACTION = 'POST /telegram/webhook/:connectionId';

type Envelope = [Record<string, unknown>, [{ type: string }, Record<string, unknown>][]];

/** Поддельный Bot API: на любой запрос отвечает отправленным сообщением */
function startFakeBotApi(): Promise<Server> {
  const sent = { message_id: 1, date: 0, chat: { id: 1, type: 'private' } };
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true, result: sent }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(server);
    });
  });
}

/** Адрес исходящего запроса к поддельному Bot API — так его пишет трассировка http */
const SEND_MESSAGE_CALL = /^POST http:\/\/127\.0\.0\.1:\d+\/bot\[redacted\]\/sendMessage$/;

function transactions(envelopes: Envelope[]): Record<string, unknown>[] {
  return envelopes.flatMap(([, items]) =>
    items.filter(([header]) => header.type === 'transaction').map(([, body]) => body)
  );
}

function spanDescriptions(transaction: Record<string, unknown> | undefined): unknown[] {
  const spans = (transaction?.spans ?? []) as { description?: string }[];
  return spans.map((span) => span.description);
}

describe('sentry tracing', () => {
  let envelopes: Envelope[] = [];
  let server: Server;
  let api: Api;

  beforeAll(async () => {
    Sentry.getClient()?.on('beforeEnvelope', (envelope) => {
      envelopes.push(envelope as unknown as Envelope);
    });
    server = await startFakeBotApi();
    const { port } = server.address() as AddressInfo;
    api = new GrammyApi(TOKEN, { apiRoot: `http://127.0.0.1:${String(port)}` });
  });

  beforeEach(() => {
    envelopes = [];
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('should send no bot token in a webhook transaction whose update calls Bot API', async () => {
    await Sentry.startSpan({ name: WEBHOOK_TRANSACTION, op: 'http.server' }, () =>
      api.sendMessage(1, 'hello')
    );
    await Sentry.flush(2000);

    const webhook = transactions(envelopes).find(
      (item) => item.transaction === WEBHOOK_TRANSACTION
    );
    expect(spanDescriptions(webhook)).toContainEqual(expect.stringMatching(SEND_MESSAGE_CALL));
    expect(JSON.stringify(envelopes)).not.toContain(TOKEN);
  });

  it('should send no bot token when Bot API is called after the webhook request ended', async () => {
    let queued: Promise<unknown> = Promise.resolve();
    Sentry.startSpan({ name: WEBHOOK_TRANSACTION, op: 'http.server' }, () => {
      queued = new Promise((resolve) => setTimeout(resolve, 50)).then(() =>
        api.sendMessage(1, 'later')
      );
    });
    await queued;
    await Sentry.flush(2000);

    const names = transactions(envelopes).map((item) => item.transaction);
    expect(names).toContainEqual(expect.stringMatching(SEND_MESSAGE_CALL));
    expect(JSON.stringify(envelopes)).not.toContain(TOKEN);
  });

  it('should send no bot token in the trace header of a transaction named by a Bot API address', async () => {
    Sentry.startSpan(
      { name: `POST https://api.telegram.org/bot${TOKEN}/getMe`, op: 'http.client' },
      () => {
        // запрос без родителя: имя transaction попадает и в заголовок конверта
      }
    );
    await Sentry.flush(2000);

    const headers = envelopes.map(
      ([header]) => header.trace as { transaction?: string } | undefined
    );
    expect(headers).toContainEqual(
      expect.objectContaining({ transaction: 'POST https://api.telegram.org/bot[redacted]/getMe' })
    );
    expect(JSON.stringify(envelopes)).not.toContain(TOKEN);
  });

  it('should strip bot tokens from a span passed to beforeSendSpan', () => {
    const beforeSendSpan = Sentry.getClient()?.getOptions().beforeSendSpan;
    const span = {
      span_id: 'a1b2c3d4e5f60718',
      trace_id: '0123456789abcdef0123456789abcdef',
      start_timestamp: 1765350000,
      description: `POST https://api.telegram.org/bot${TOKEN}/sendMessage`,
      data: {
        url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
        'http.response.status_code': 200,
      },
    } as SpanJSON;

    const kept = beforeSendSpan?.(span);

    expect(kept?.description).toBe('POST https://api.telegram.org/bot[redacted]/sendMessage');
    expect(kept?.data['http.response.status_code']).toBe(200);
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
  });
});
