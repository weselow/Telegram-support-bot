import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import { privateEditHandler, supportEditHandler } from '../edit.js';

vi.mock('../../../services/ticket.service.js', () => ({
  findUserByTgId: vi.fn(),
  findUserByTopicId: vi.fn(),
}));

vi.mock('../../../services/message.service.js', () => ({
  editMirroredUserMessage: vi.fn(),
}));

vi.mock('../../../services/reply.service.js', () => ({
  editSupportReply: vi.fn(),
  supportReplyFromTopic: vi.fn(),
}));

vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    findByTopicMessageId: vi.fn(),
    findInternalNoteByTopicMessageId: vi.fn(),
    updateInternalNoteText: vi.fn(),
  },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1007000000007 };

type MockContext = {
  project: ProjectScope;
  from?: { id: number; is_bot: boolean };
  editedMessage?: {
    message_id: number;
    message_thread_id?: number;
    text?: string;
    caption?: string;
  };
};

describe('edit', () => {
  let findUserByTopicId: Mock;
  let editSupportReply: Mock;
  let supportReplyFromTopic: Mock;
  let findByTopicMessageId: Mock;
  let captureError: Mock;
  let ctx: MockContext;

  const neutralReply = { text: 'Edited reply' };
  const record = { id: 'map-1', dmMessageId: 555, topicMessageId: 7 };

  beforeEach(async () => {
    vi.clearAllMocks();

    const ticketService = await import('../../../services/ticket.service.js');
    const replyService = await import('../../../services/reply.service.js');
    const repo = await import('../../../db/repositories/message.repository.js');
    const sentry = await import('../../../config/sentry.js');

    findUserByTopicId = ticketService.findUserByTopicId as Mock;
    editSupportReply = replyService.editSupportReply as Mock;
    supportReplyFromTopic = replyService.supportReplyFromTopic as Mock;
    findByTopicMessageId = repo.messageRepository.findByTopicMessageId as Mock;
    captureError = sentry.captureError as Mock;

    supportReplyFromTopic.mockReturnValue(neutralReply);
    findByTopicMessageId.mockResolvedValue(record);

    ctx = {
      project: PROJECT,
      from: { id: 42, is_bot: false },
      editedMessage: { message_id: 7, message_thread_id: 100, text: 'Edited reply' },
    };
  });

  describe('privateEditHandler', () => {
    let findUserByTgId: Mock;
    let editMirroredUserMessage: Mock;

    beforeEach(async () => {
      findUserByTgId = (await import('../../../services/ticket.service.js')).findUserByTgId as Mock;
      editMirroredUserMessage = (await import('../../../services/message.service.js'))
        .editMirroredUserMessage as Mock;
      findUserByTgId.mockResolvedValue({ id: 'user-1', tgUserId: BigInt(42) });
      ctx.editedMessage = { message_id: 31, text: 'исправленный вопрос' };
      Object.assign(ctx, { api: { editMessageText: vi.fn() } });
    });

    it('should mirror the edit into the support group of the bot project', async () => {
      await privateEditHandler(ctx as unknown as BotContext);

      expect(editMirroredUserMessage).toHaveBeenCalledWith(
        {
          api: (ctx as unknown as BotContext).api,
          projectId: PROJECT.projectId,
          groupId: PROJECT.groupId,
        },
        ctx.editedMessage,
        'user-1'
      );
    });

    it('should look the visitor up in the bot project', async () => {
      await privateEditHandler(ctx as unknown as BotContext);

      expect(findUserByTgId.mock.calls[0]?.[0]).toBe(PROJECT.projectId);
    });

    it('should mirror nothing when the project has no support group', async () => {
      ctx.project = { ...PROJECT, groupId: null };

      await privateEditHandler(ctx as unknown as BotContext);

      expect(editMirroredUserMessage).not.toHaveBeenCalled();
    });
  });

  describe('supportEditHandler', () => {
    it('should edit the reply through the service with its history record', async () => {
      const user = { id: 'user-1', tgUserId: BigInt(999), webSessionId: null };
      findUserByTopicId.mockResolvedValue(user);

      await supportEditHandler(ctx as unknown as BotContext);

      expect(findUserByTopicId).toHaveBeenCalledWith(PROJECT.projectId, 100);
      expect(findByTopicMessageId).toHaveBeenCalledWith('user-1', 7);
      expect(supportReplyFromTopic).toHaveBeenCalledWith(ctx.editedMessage);
      expect(editSupportReply).toHaveBeenCalledWith(user, neutralReply, record);
    });

    it('should hand a web-only user to the service without checking channels', async () => {
      const user = { id: 'user-1', tgUserId: null, webSessionId: 'session-1' };
      findUserByTopicId.mockResolvedValue(user);

      await supportEditHandler(ctx as unknown as BotContext);

      expect(editSupportReply).toHaveBeenCalledWith(user, neutralReply, record);
    });

    it('should skip a message that has no history record', async () => {
      findUserByTopicId.mockResolvedValue({ id: 'user-1', tgUserId: BigInt(999) });
      findByTopicMessageId.mockResolvedValue(null);

      await supportEditHandler(ctx as unknown as BotContext);

      expect(editSupportReply).not.toHaveBeenCalled();
    });

    it('should skip a topic without a user', async () => {
      findUserByTopicId.mockResolvedValue(null);

      await supportEditHandler(ctx as unknown as BotContext);

      expect(findByTopicMessageId).not.toHaveBeenCalled();
      expect(editSupportReply).not.toHaveBeenCalled();
    });

    it.each([['// note'], ['#internal note']])(
      'should update the text of internal note %s without touching the visitor',
      async (text) => {
        const { messageRepository } = await import('../../../db/repositories/message.repository.js');
        findUserByTopicId.mockResolvedValue({ id: 'user-1' });
        (messageRepository.findInternalNoteByTopicMessageId as Mock).mockResolvedValue({ id: 'note-1' });
        ctx.editedMessage = { message_id: 7, message_thread_id: 100, text };

        await supportEditHandler(ctx as unknown as BotContext);

        expect(messageRepository.updateInternalNoteText).toHaveBeenCalledWith('note-1', text);
        expect(editSupportReply).not.toHaveBeenCalled();
      }
    );

    it('should ignore edits made by bots', async () => {
      ctx.from = { id: 1, is_bot: true };

      await supportEditHandler(ctx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it('should ignore messages outside a topic', async () => {
      ctx.editedMessage = { message_id: 7, text: 'Edited' };

      await supportEditHandler(ctx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it('should report a failed edit and not throw', async () => {
      const error = new Error('Message to edit not found');
      findUserByTopicId.mockResolvedValue({ id: 'user-1', tgUserId: BigInt(999) });
      editSupportReply.mockRejectedValue(error);

      await expect(supportEditHandler(ctx as unknown as BotContext)).resolves.toBeUndefined();

      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ action: 'editSupportReply', topicId: 100, userId: 'user-1' })
      );
    });
  });
});
