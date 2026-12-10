import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext } from '../../context.js';
import { phoneChangeHandler, phoneConfirmHandler } from '../phone.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(), findByTgUserId: vi.fn(), updatePhone: vi.fn() },
}));

vi.mock('../../../db/repositories/event.repository.js', () => ({
  eventRepository: { create: vi.fn() },
}));

vi.mock('../onboarding.js', () => ({
  handleOnboardingContact: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1001234567890 };

describe('phone', () => {
  let findById: Mock;
  let ctx: {
    project: typeof PROJECT;
    from: { id: number };
    callbackQuery: { data: string };
    answerCallbackQuery: Mock;
    editMessageReplyMarkup: Mock;
    reply: Mock;
  };

  const visitor = { id: 'user-1', projectId: PROJECT.projectId, tgUserId: BigInt(555), phone: '+7' };

  beforeEach(async () => {
    vi.clearAllMocks();
    findById = (await import('../../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    findById.mockResolvedValue(visitor);

    ctx = {
      project: PROJECT,
      from: { id: 555 },
      callbackQuery: { data: '' },
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
      reply: vi.fn().mockResolvedValue({}),
    };
  });

  describe.each([
    ['phoneConfirmHandler', phoneConfirmHandler, 'phone_confirm:user-1'],
    ['phoneChangeHandler', phoneChangeHandler, 'phone_change:user-1'],
  ])('%s', (_, handler, data) => {
    beforeEach(() => {
      ctx.callbackQuery.data = data;
    });

    it('should serve the visitor of the bot project', async () => {
      await handler(ctx as unknown as BotContext);

      expect(ctx.editMessageReplyMarkup).toHaveBeenCalled();
    });

    it('should treat a visitor of another project as not found', async () => {
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });

      await handler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
        text: messages.callbacks.userNotFound,
      });
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
      expect(ctx.reply).not.toHaveBeenCalled();
    });
  });
});
