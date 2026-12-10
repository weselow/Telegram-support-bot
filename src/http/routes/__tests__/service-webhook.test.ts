import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../bot/bot-registry.js', () => ({
  WEBHOOK_PATH: '/telegram/webhook/',
  enqueueUpdate: vi.fn(),
  findWebhookTarget: vi.fn(),
}));

vi.mock('../../../bot/service-bot.js', () => ({
  SERVICE_WEBHOOK_PATH: '/telegram/service-webhook',
  enqueueServiceUpdate: vi.fn(),
  isServiceWebhookOpen: vi.fn(),
  serviceWebhookSecret: () => 'service-secret',
}));

import { telegramWebhookRoute } from '../telegram-webhook.js';
import { enqueueServiceUpdate, isServiceWebhookOpen } from '../../../bot/service-bot.js';
import { logger } from '../../../utils/logger.js';

const UPDATE = { update_id: 1, message: { message_id: 1 } };

describe('telegram-webhook (service bot)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(isServiceWebhookOpen).mockReturnValue(true);
    vi.mocked(enqueueServiceUpdate).mockReturnValue('queued');
    app = Fastify();
    await app.register(telegramWebhookRoute);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  function post(secret: string | null, payload: unknown = UPDATE) {
    return app.inject({
      method: 'POST',
      url: '/telegram/service-webhook',
      headers: secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret },
      payload: payload as object,
    });
  }

  it('should queue an update with the right secret', async () => {
    const response = await post('service-secret');

    expect(response.statusCode).toBe(200);
    expect(enqueueServiceUpdate).toHaveBeenCalledWith(UPDATE);
  });

  it.each([
    ['a wrong secret', 'wrong'],
    ['no secret', null],
  ])('should reject %s without reading the body', async (_name, secret) => {
    const response = await post(secret);

    expect(response.statusCode).toBe(401);
    expect(enqueueServiceUpdate).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('service-secret');
  });

  it('should reject updates while the service bot is not taking webhooks', async () => {
    vi.mocked(isServiceWebhookOpen).mockReturnValue(false);

    expect((await post('service-secret')).statusCode).toBe(401);
  });

  it('should refuse a body that is not an update', async () => {
    expect((await post('service-secret', { hello: 1 })).statusCode).toBe(400);
  });

  it.each([
    ['full', 503],
    ['stopped', 503],
  ] as const)('should answer 503 when the queue is %s', async (outcome, code) => {
    vi.mocked(enqueueServiceUpdate).mockReturnValue(outcome);

    expect((await post('service-secret')).statusCode).toBe(code);
  });
});
