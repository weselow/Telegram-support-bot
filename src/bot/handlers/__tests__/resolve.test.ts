import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import { resolveCallbackHandler } from '../resolve.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../../services/status.service.js', () => ({
  autoChangeStatus: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 1, connectionId: 'connection-1', groupId: -1009000000009 };

type MockContext = {
  project: ProjectScope;
  from: { id: number };
  callbackQuery: { data: string };
  answerCallbackQuery: Mock;
  api: { sendMessage: Mock };
};

describe('resolve', () => {
  let findById: Mock;
  let autoChangeStatus: Mock;
  let ctx: MockContext;

  const visitor = {
    id: 'user-1',
    projectId: PROJECT.projectId,
    tgUserId: BigInt(555),
    topicId: 342,
    status: 'IN_PROGRESS',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    findById = (await import('../../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    autoChangeStatus = (await import('../../../services/status.service.js'))
      .autoChangeStatus as Mock;
    findById.mockResolvedValue(visitor);
    autoChangeStatus.mockResolvedValue({ changed: true });

    ctx = {
      project: PROJECT,
      from: { id: 555 },
      callbackQuery: { data: 'resolve:user-1' },
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      api: { sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }) },
    };
  });

  describe('resolveCallbackHandler', () => {
    it('should tell the support group of the bot project that the client closed the ticket', async () => {
      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.thanksClosed });
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: ctx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        visitor,
        'CLIENT_RESOLVED'
      );
      expect(ctx.api.sendMessage).toHaveBeenCalledWith(
        PROJECT.groupId,
        messages.resolve.clientClosed,
        { message_thread_id: 342 }
      );
    });

    it('should close the ticket without a topic note when the project has no support group', async () => {
      ctx.project = { ...PROJECT, groupId: null };
      const { logger } = await import('../../../utils/logger.js');

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(autoChangeStatus).toHaveBeenCalledWith(null, visitor, 'CLIENT_RESOLVED');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.thanksClosed });
      expect(ctx.api.sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT.projectId, userId: 'user-1' }),
        'Project has no support group, resolve note not sent'
      );
    });

    it('should not close a ticket of another project', async () => {
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
        text: messages.callbacks.ticketNotFound,
      });
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should not close a ticket of another visitor', async () => {
      ctx.from = { id: 777 };

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.notYourTicket });
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });
  });
});
