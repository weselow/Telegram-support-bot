import { describe, it, expect, beforeEach, vi } from 'vitest';
import { inspect } from 'node:util';
import { Api, Bot, BotError, Context, GrammyError, HttpError } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';

vi.mock('../../config/env.js', () => ({
  env: { BOT_TOKEN: '1:token', SUPPORT_GROUP_ID: '-1001234567890' },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../handlers/start.js', () => ({ startHandler: vi.fn() }));
vi.mock('../handlers/message.js', () => ({ privateMessageHandler: vi.fn() }));
vi.mock('../handlers/support.js', () => ({ supportMessageHandler: vi.fn() }));
vi.mock('../handlers/callback.js', () => ({ callbackHandler: vi.fn() }));
vi.mock('../handlers/edit.js', () => ({
  privateEditHandler: vi.fn(),
  supportEditHandler: vi.fn(),
}));
vi.mock('../handlers/private-callback.js', () => ({ privateCallbackHandler: vi.fn() }));
vi.mock('../handlers/phone.js', () => ({ contactHandler: vi.fn() }));
vi.mock('../handlers/history.js', () => ({ historyHandler: vi.fn() }));

import { registerHandlers } from '../bot.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

const TOKEN = '777777777:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const OWNER = { projectId: 7, connectionId: '77777777-7777-4777-8777-777777777777' };

const ME: UserFromGetMe = {
  id: 777777777,
  is_bot: true,
  first_name: 'Bot',
  username: 'bot_7',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

function failedUpdate(instance: Bot, error: unknown): BotError {
  const update = {
    update_id: 701,
    message: {
      message_id: 1,
      date: 1765350000,
      chat: { id: 555, type: 'private' as const, first_name: 'Посетитель' },
      text: 'привет',
    },
  };
  return new BotError(error, new Context(update, instance.api, ME));
}

describe('bot', () => {
  describe('registerHandlers', () => {
    let instance: Bot;

    beforeEach(() => {
      vi.clearAllMocks();
      instance = new Bot(TOKEN, { botInfo: ME });
      registerHandlers(instance, OWNER);
    });

    it.each([
      [
        'grammyError',
        new GrammyError(
          "Call to 'sendMessage' failed!",
          { ok: false, error_code: 400, description: 'Bad Request: chat not found' },
          'sendMessage',
          {}
        ),
      ],
      ['httpError', new HttpError("Network request for 'sendMessage' failed!", new Error('reset'))],
      ['unknownError', new Error('handler failed')],
    ])('should name the bot owner when reporting a %s', async (action, error) => {
      await instance.errorHandler(failedUpdate(instance, error));

      expect(logger.error).toHaveBeenCalledWith(
        { ...OWNER, updateId: 701 },
        'Error while handling update'
      );
      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ ...OWNER, updateId: 701, action })
      );
    });

    it('should not log the bot token', async () => {
      await instance.errorHandler(failedUpdate(instance, new Error('handler failed')));

      expect(inspect(vi.mocked(logger.error).mock.calls, { depth: 20 })).not.toContain(TOKEN);
      expect(instance.api).toBeInstanceOf(Api);
    });
  });
});
