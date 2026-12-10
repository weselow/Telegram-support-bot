import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import * as Sentry from '@sentry/node';
import type { FastifyInstance } from 'fastify';
import type { SpanJSON } from '@sentry/core';

/*
 * Настоящие Sentry SDK и Fastify: адрес приёма Sentry — закрытый порт,
 * конверты перехватываются до отправки. Fastify и маршрут грузятся после
 * Sentry.init — как в приложении, где sentry.ts грузится первым. Реестр ботов
 * подменён: обработка обновления в очереди — ошибка с исходящим span, после
 * ответа Telegram, в области запроса (так очередь её и наследует).
 */
vi.mock('../env.js', () => ({
  env: { SENTRY_DSN: 'http://public@127.0.0.1:9/1', NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const CONNECTION_ID = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const SECRET = 'wh-secret-5e8b1c0d9a7f4e3b2a1c0d9e8f7a6b5c';
const SESSION = 'sess-7f3a9c1e5b2d4f6a8c0e1b3d5f7a9c2e';
const VISITOR_TEXT = 'Здравствуйте, у меня не открывается личный кабинет';
const VISITOR_PHONE = '+79161234567';

let handled: Promise<void> = Promise.resolve();

vi.mock('../../bot/bot-registry.js', () => ({
  WEBHOOK_PATH: '/telegram/webhook/',
  findWebhookTarget: () => ({ projectId: 1, webhookSecret: SECRET }),
  enqueueUpdate: () => {
    handled = new Promise<void>((resolve) => setTimeout(resolve, 20)).then(() => {
      Sentry.startSpan({ name: 'sendMessage', op: 'http.client' }, () => {
        captureError(new Error('update handling failed'), { action: 'grammyError' });
      });
    });
    return 'queued';
  },
}));

const { captureError } = await import('../sentry.js');
const { default: Fastify } = await import('fastify');
const { telegramWebhookRoute } = await import('../../http/routes/telegram-webhook.js');

type Envelope = [Record<string, unknown>, [{ type: string }, Record<string, unknown>][]];

function items(envelopes: Envelope[], type: string): Record<string, unknown>[] {
  return envelopes.flatMap(([, list]) =>
    list.filter(([header]) => header.type === type).map(([, body]) => body)
  );
}

describe('sentry request headers', () => {
  let envelopes: Envelope[] = [];
  let server: FastifyInstance;
  let origin: string;

  beforeAll(async () => {
    Sentry.getClient()?.on('beforeEnvelope', (envelope) => {
      envelopes.push(envelope as unknown as Envelope);
    });
    server = Fastify();
    telegramWebhookRoute(server);
    server.get('/api/chat/history', () => {
      captureError(new Error('history failed'), { action: 'chatHistory' });
      return { success: true };
    });
    origin = await server.listen({ port: 0, host: '127.0.0.1' });
  });

  beforeEach(() => {
    envelopes = [];
  });

  afterAll(async () => {
    await server.close();
  });

  it('should send no webhook secret in the webhook transaction, its spans and the handling error', async () => {
    const response = await fetch(`${origin}/telegram/webhook/${CONNECTION_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
      body: JSON.stringify({ update_id: 1 }),
    });
    await handled;
    await Sentry.flush(2000);

    expect(response.status).toBe(200);
    expect(items(envelopes, 'transaction').length).toBeGreaterThan(0);
    expect(items(envelopes, 'event')).toContainEqual(
      expect.objectContaining({
        request: expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'content-type': 'application/json' }),
        }),
      })
    );
    expect(JSON.stringify(envelopes)).not.toContain(SECRET);
  });

  it('should send no body of a webhook update, with the visitor text and phone', async () => {
    const response = await fetch(`${origin}/telegram/webhook/${CONNECTION_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
      body: JSON.stringify({
        update_id: 2,
        message: {
          message_id: 7,
          text: VISITOR_TEXT,
          contact: { phone_number: VISITOR_PHONE, first_name: 'Анна' },
        },
      }),
    });
    await handled;
    await Sentry.flush(2000);

    expect(response.status).toBe(200);
    expect(items(envelopes, 'transaction').length).toBeGreaterThan(0);
    expect(items(envelopes, 'event')).toContainEqual(
      expect.objectContaining({ request: expect.objectContaining({ method: 'POST' }) })
    );
    expect(JSON.stringify(envelopes)).not.toContain(VISITOR_TEXT);
    expect(JSON.stringify(envelopes)).not.toContain(VISITOR_PHONE);
    expect(JSON.stringify(envelopes)).not.toContain('Анна');
  });

  it('should drop request data of an event whatever collected it', async () => {
    const beforeSend = Sentry.getClient()?.getOptions().beforeSend;
    const event: Sentry.ErrorEvent = {
      request: { method: 'POST', data: { message: { text: VISITOR_TEXT } } },
    };

    const kept = await beforeSend?.(event, {});

    expect(kept?.request).toEqual({ method: 'POST' });
  });

  it('should send no session cookie or credentials of a request', async () => {
    const response = await fetch(`${origin}/api/chat/history`, {
      headers: {
        cookie: `chat_session=${SESSION}; theme=dark`,
        authorization: `Bearer ${SESSION}`,
        'x-api-key': SESSION,
      },
    });
    await Sentry.flush(2000);

    expect(response.status).toBe(200);
    expect(items(envelopes, 'event')).toContainEqual(
      expect.objectContaining({ request: expect.objectContaining({ method: 'GET' }) })
    );
    expect(JSON.stringify(envelopes)).not.toContain(SESSION);
  });

  it('should drop secret headers from span data and keep the others', () => {
    const beforeSendSpan = Sentry.getClient()?.getOptions().beforeSendSpan;
    const span = {
      span_id: 'a1b2c3d4e5f60718',
      trace_id: '0123456789abcdef0123456789abcdef',
      start_timestamp: 1765350000,
      data: {
        'http.request.header.x_telegram_bot_api_secret_token': SECRET,
        'http.request.header.cookie': `chat_session=${SESSION}`,
        'http.request.header.Authorization': `Bearer ${SESSION}`,
        'http.request.header.x_api_key': SESSION,
        'http.response.header.set_cookie': `chat_session=${SESSION}`,
        'http.request.header.content_type': 'application/json',
        'http.response.status_code': 200,
      },
    } as SpanJSON;

    const kept = beforeSendSpan?.(span);

    expect(kept?.data).toEqual({
      'http.request.header.content_type': 'application/json',
      'http.response.status_code': 200,
    });
  });

  it('should drop secret headers from the trace context and spans of a transaction', async () => {
    const beforeSendTransaction = Sentry.getClient()?.getOptions().beforeSendTransaction;
    const data = {
      'http.request.header.cookie': `chat_session=${SESSION}`,
      'http.request.header.host': 'support.example',
    };
    const transaction: Sentry.TransactionEvent = {
      type: 'transaction',
      contexts: {
        trace: { trace_id: '0123456789abcdef0123456789abcdef', span_id: 'a1b2c3d4e5f60718', data },
      },
      spans: [{ span_id: 'b1', trace_id: 't1', start_timestamp: 1, data: { ...data } }],
    };

    const kept = await beforeSendTransaction?.(transaction, {});

    expect(kept?.contexts?.trace?.data).toEqual({ 'http.request.header.host': 'support.example' });
    expect(kept?.spans?.[0]?.data).toEqual({ 'http.request.header.host': 'support.example' });
  });
});
