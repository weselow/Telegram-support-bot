import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../../generated/prisma/client.js';
import { issueGroupCode, cancelGroupRelink, getRelinkState } from '../../../services/wizard-group.service.js';

vi.mock('../../../services/wizard-group.service.js', () => ({
  issueGroupCode: vi.fn(), cancelGroupRelink: vi.fn(), getRelinkState: vi.fn(),
}));

vi.mock('../../../services/telegram-settings.service.js', () => ({
  getTelegramSettings: vi.fn(),
  getTelegramBotUsername: vi.fn(),
  checkTelegramSettings: vi.fn(),
  replaceBotToken: vi.fn(),
  reportTelegramSettingsFailure: vi.fn(),
}));
vi.mock('../../../services/wizard-bot.service.js', () => ({
  parseBotToken: (body: unknown) =>
    typeof body === 'object' &&
    body !== null &&
    'token' in body &&
    typeof body.token === 'string' &&
    /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/.test(body.token.trim())
      ? body.token.trim()
      : null,
}));
vi.mock('../../../utils/logger.js', () => ({ logger: { info: vi.fn() } }));
vi.mock('../../utils/admin-project.js', () => ({
  getAdminProject: (request: { adminProject: Project }) => request.adminProject,
}));

import { adminTelegramRoutes } from '../admin/telegram.js';
import {
  checkTelegramSettings,
  getTelegramSettings,
  getTelegramBotUsername,
  replaceBotToken,
  reportTelegramSettingsFailure,
} from '../../../services/telegram-settings.service.js';

const PATH = '/api/admin/projects/10/telegram';
const token = `123456:${'a'.repeat(35)}`;
const view = { bot: null, group: null };

describe('admin-telegram', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.mocked(getRelinkState).mockResolvedValue(null);
    vi.mocked(getTelegramSettings).mockResolvedValue(view);
    vi.mocked(getTelegramBotUsername).mockResolvedValue('support_bot');
    vi.mocked(checkTelegramSettings).mockResolvedValue(view);
    vi.mocked(replaceBotToken).mockResolvedValue(null);
    app = Fastify();
    app.decorateRequest('adminProject', null);
    app.addHook('preHandler', async (request) => {
      request.adminProject = { id: 10, accountId: 4 } as Project;
    });
    adminTelegramRoutes(app);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  it('should give the view without the token', async () => {
    const response = await app.inject({ method: 'GET', url: PATH });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true, data: { ...view, relink: null } });
  });

  it('should give the pending relink with the settings', async () => {
    const relink = { code: 'ABCDEFGH', expiresAt: new Date().toISOString(), error: null };
    vi.mocked(getRelinkState).mockResolvedValue(relink);
    const response = await app.inject({ method: 'GET', url: PATH });
    expect(response.json()).toMatchObject({ data: { relink } });
  });

  it('should issue a code for another group without checking the old group', async () => {
    vi.mocked(issueGroupCode).mockResolvedValue({ code: 'ABCDEFGH', expiresAt: new Date() });
    const response = await app.inject({ method: 'POST', url: `${PATH}/group/code` });
    expect(response.statusCode).toBe(200);
    expect(issueGroupCode).toHaveBeenCalledWith(10, { relink: true });
    expect(checkTelegramSettings).not.toHaveBeenCalled();
  });

  it('should cancel the code and keep the old group', async () => {
    const response = await app.inject({ method: 'DELETE', url: `${PATH}/group/code` });
    expect(response.statusCode).toBe(200);
    expect(cancelGroupRelink).toHaveBeenCalledWith(10);
  });

  it.each(['POST', 'DELETE'] as const)('should report a failed %s group code request', async (method) => {
    vi.mocked(issueGroupCode).mockRejectedValue(new Error('Сбой'));
    vi.mocked(cancelGroupRelink).mockRejectedValue(new Error('Сбой'));
    const response = await app.inject({ method, url: `${PATH}/group/code` });
    expect(response.statusCode).toBe(500);
    expect(reportTelegramSettingsFailure).toHaveBeenCalled();
  });

  it('should check the connection', async () => {
    const response = await app.inject({ method: 'POST', url: `${PATH}/check` });
    expect(response.statusCode).toBe(200);
    expect(checkTelegramSettings).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }));
  });

  it('should replace the token and return only the view', async () => {
    const response = await app.inject({ method: 'PUT', url: `${PATH}/token`, payload: { token } });
    expect(response.statusCode).toBe(200);
    expect(replaceBotToken).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }), token);
    expect(response.body).not.toContain(token);
  });

  it('should answer 400 INVALID_TOKEN without calling Telegram', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `${PATH}/token`,
      payload: { token: 'не токен' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
    expect(replaceBotToken).not.toHaveBeenCalled();
  });

  it.each([
    ['TELEGRAM_UNAVAILABLE', 502],
    ['BOT_NOT_CONNECTED', 409],
    ['OTHER_BOT', 409],
    ['WEBHOOK_FAILED', 502],
  ] as const)('should answer %s with %s', async (refusal, status) => {
    vi.mocked(replaceBotToken).mockResolvedValue(refusal);
    const response = await app.inject({ method: 'PUT', url: `${PATH}/token`, payload: { token } });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: { code: refusal } });
    expect(response.body).not.toContain(token);
  });

  it('should answer 400 TOKEN_REJECTED when Telegram does not accept the token', async () => {
    vi.mocked(replaceBotToken).mockResolvedValue('TOKEN_REJECTED');
    const response = await app.inject({ method: 'PUT', url: `${PATH}/token`, payload: { token } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'TOKEN_REJECTED' } });
  });

  it('should name the connected bot in the OTHER_BOT refusal', async () => {
    vi.mocked(replaceBotToken).mockResolvedValue('OTHER_BOT');
    vi.mocked(getTelegramBotUsername).mockResolvedValue('original_bot');
    const response = await app.inject({ method: 'PUT', url: `${PATH}/token`, payload: { token } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: 'OTHER_BOT',
        message: 'Это токен другого бота. Подойдёт только токен @original_bot.',
      },
    });
    expect(getTelegramSettings).not.toHaveBeenCalled();
  });

  it.each(['GET', 'POST', 'PUT'] as const)(
    'should answer 500 safely when %s fails',
    async (method) => {
      const error = new Error(token);
      vi.mocked(getTelegramSettings).mockRejectedValue(error);
      vi.mocked(checkTelegramSettings).mockRejectedValue(error);
      vi.mocked(replaceBotToken).mockRejectedValue(error);
      const tail = method === 'GET' ? '' : method === 'POST' ? '/check' : '/token';
      const response = await app.inject({
        method,
        url: `${PATH}${tail}`,
        ...(method === 'PUT' ? { payload: { token } } : {}),
      });
      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain(token);
      expect(reportTelegramSettingsFailure).toHaveBeenCalled();
    }
  );
});
