import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Message } from 'grammy/types';
import type { MessageMap, User } from '../../generated/prisma/client.js';
import { deliverSupportReply, editSupportReply, supportReplyFromTopic } from '../reply.service.js';

vi.mock('../../channels/telegram-visitor.js', () => ({
  telegramVisitor: { deliverReply: vi.fn(), editReply: vi.fn() },
}));

vi.mock('../../channels/web-visitor.js', () => ({
  webVisitor: { deliverReply: vi.fn() },
}));

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    createWebMessage: vi.fn(),
    updateDmMessageId: vi.fn(),
    deleteById: vi.fn(),
  },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

describe('reply.service', () => {
  let telegramDeliver: Mock;
  let telegramEdit: Mock;
  let webDeliver: Mock;
  let createWebMessage: Mock;
  let updateDmMessageId: Mock;
  let deleteById: Mock;
  let captureError: Mock;

  const record = {
    id: 'map-1',
    userId: 'user-1',
    dmMessageId: null,
    topicMessageId: 100,
    createdAt: new Date('2026-12-10T10:00:00.000Z'),
  } as MessageMap;

  const recordWithDm = { ...record, dmMessageId: 555 } as MessageMap;

  const linkedVisitor = {
    id: 'user-1',
    tgUserId: BigInt(999),
    webSessionId: 'session-1',
  } as User;

  const telegramVisitor = { id: 'user-1', tgUserId: BigInt(999), webSessionId: null } as User;
  const webVisitor = { id: 'user-1', tgUserId: null, webSessionId: 'session-1' } as User;

  const textReply = supportReplyFromTopic({
    message_id: 100,
    text: 'Hello user',
  } as Message);

  beforeEach(async () => {
    vi.clearAllMocks();

    const telegram = await import('../../channels/telegram-visitor.js');
    const web = await import('../../channels/web-visitor.js');
    const repo = await import('../../db/repositories/message.repository.js');
    const sentry = await import('../../config/sentry.js');

    telegramDeliver = telegram.telegramVisitor.deliverReply as Mock;
    telegramEdit = telegram.telegramVisitor.editReply as Mock;
    webDeliver = web.webVisitor.deliverReply as Mock;
    createWebMessage = repo.messageRepository.createWebMessage as Mock;
    updateDmMessageId = repo.messageRepository.updateDmMessageId as Mock;
    deleteById = repo.messageRepository.deleteById as Mock;
    captureError = sentry.captureError as Mock;

    createWebMessage.mockResolvedValue(record);
    updateDmMessageId.mockResolvedValue(recordWithDm);
    deleteById.mockResolvedValue(undefined);
    telegramDeliver.mockResolvedValue({ delivered: true, messageId: 555 });
    webDeliver.mockResolvedValue({ delivered: true });
  });

  describe('supportReplyFromTopic', () => {
    it('should take text, attachment and the topic message from a topic message', () => {
      const message = {
        message_id: 101,
        caption: 'See this',
        photo: [{ file_id: 'photo-1', file_unique_id: 'p1', width: 800, height: 600 }],
      } as Message;

      expect(supportReplyFromTopic(message)).toEqual({
        text: 'See this',
        mediaFileId: 'photo-1',
        mediaType: 'IMAGE',
        mediaDuration: undefined,
        topicMessage: message,
      });
    });

    it('should leave text empty for an attachment without caption', () => {
      const message = {
        message_id: 102,
        voice: { file_id: 'voice-1', file_unique_id: 'v1', duration: 7 },
      } as Message;

      expect(supportReplyFromTopic(message)).toEqual(
        expect.objectContaining({ text: '', mediaFileId: 'voice-1', mediaDuration: 7 })
      );
    });
  });

  describe('deliverSupportReply', () => {
    it('should store exactly one record when the visitor has both channels', async () => {
      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(createWebMessage).toHaveBeenCalledTimes(1);
      expect(createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: 100,
        direction: 'SUPPORT_TO_USER',
        channel: 'TELEGRAM',
        text: 'Hello user',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
      });
      expect(telegramDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, recordWithDm);
      expect(deleteById).not.toHaveBeenCalled();
      expect(result).toEqual(recordWithDm);
    });

    it('should deliver to the DM before the widget', async () => {
      await deliverSupportReply(linkedVisitor, textReply);

      const dmOrder = telegramDeliver.mock.invocationCallOrder[0] ?? 0;
      const webOrder = webDeliver.mock.invocationCallOrder[0] ?? 0;
      expect(dmOrder).toBeLessThan(webOrder);
    });

    it('should create the record before any channel sends', async () => {
      await deliverSupportReply(linkedVisitor, textReply);

      const createOrder = createWebMessage.mock.invocationCallOrder[0] ?? Infinity;
      const dmOrder = telegramDeliver.mock.invocationCallOrder[0] ?? 0;
      expect(createOrder).toBeLessThan(dmOrder);
    });

    it('should write the DM message number for a Telegram-only visitor', async () => {
      const result = await deliverSupportReply(telegramVisitor, textReply);

      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(webDeliver).not.toHaveBeenCalled();
      expect(result).toEqual(recordWithDm);
    });

    it('should keep the record without a DM number for a web-only visitor', async () => {
      const result = await deliverSupportReply(webVisitor, textReply);

      expect(telegramDeliver).not.toHaveBeenCalled();
      expect(webDeliver).toHaveBeenCalledWith(webVisitor, textReply, record);
      expect(updateDmMessageId).not.toHaveBeenCalled();
      expect(result).toEqual(record);
    });

    it('should store a placeholder in history for a photo without caption', async () => {
      const reply = supportReplyFromTopic({
        message_id: 103,
        photo: [{ file_id: 'photo-large', file_unique_id: 'p2', width: 800, height: 600 }],
      } as Message);

      await deliverSupportReply(webVisitor, reply);

      expect(createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          topicMessageId: 103,
          text: '[Изображение]',
          mediaFileId: 'photo-large',
          mediaType: 'IMAGE',
        })
      );
    });

    it('should accept a reply without a topic message', async () => {
      const reply = { text: 'From the admin panel' };

      await deliverSupportReply(webVisitor, reply);

      expect(createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ topicMessageId: undefined, text: 'From the admin panel' })
      );
    });

    it('should drop the record when no channel sent the reply', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false });
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(deleteById).toHaveBeenCalledWith('map-1');
      expect(result).toBeNull();
    });

    it('should keep the record when only the widget sent the reply', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(updateDmMessageId).not.toHaveBeenCalled();
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(deleteById).not.toHaveBeenCalled();
      expect(result).toEqual(record);
    });

    it('should keep the record when the DM sent and the widget refused to send', async () => {
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(telegramDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, recordWithDm);
      expect(deleteById).not.toHaveBeenCalled();
      expect(result).toEqual(recordWithDm);
    });

    it('should keep the record when the DM sent and the widget has nothing to show', async () => {
      const contact = { text: '' };
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, contact);

      expect(deleteById).not.toHaveBeenCalled();
      expect(result).toEqual(recordWithDm);
    });

    it('should not create a record when the visitor has no channel', async () => {
      const visitor = { id: 'user-1', tgUserId: null, webSessionId: null } as User;

      const result = await deliverSupportReply(visitor, textReply);

      expect(createWebMessage).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('should drop the record, skip the widget and rethrow when the DM fails', async () => {
      const error = new Error('Forbidden: bot was blocked by the user');
      telegramDeliver.mockRejectedValue(error);

      await expect(deliverSupportReply(linkedVisitor, textReply)).rejects.toBe(error);

      expect(webDeliver).not.toHaveBeenCalled();
      expect(deleteById).toHaveBeenCalledWith('map-1');
    });

    it('should keep the record and rethrow when the widget fails after the DM sent', async () => {
      const error = new Error('Socket closed');
      webDeliver.mockRejectedValue(error);

      await expect(deliverSupportReply(linkedVisitor, textReply)).rejects.toBe(error);

      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(deleteById).not.toHaveBeenCalled();
    });

    it('should report a failed rollback and still rethrow the delivery error', async () => {
      const error = new Error('Network error');
      const deleteError = new Error('Database is down');
      telegramDeliver.mockRejectedValue(error);
      deleteById.mockRejectedValue(deleteError);

      await expect(deliverSupportReply(linkedVisitor, textReply)).rejects.toBe(error);

      expect(captureError).toHaveBeenCalledWith(
        deleteError,
        expect.objectContaining({ action: 'discardReplyRecord', recordId: 'map-1' })
      );
    });
  });

  describe('editSupportReply', () => {
    it('should ask the DM to edit the reply', async () => {
      const reply = supportReplyFromTopic({ message_id: 100, text: 'Edited' } as Message);

      await editSupportReply(linkedVisitor, reply, recordWithDm);

      expect(telegramEdit).toHaveBeenCalledWith(linkedVisitor, reply, recordWithDm);
    });

    it('should skip a channel that does not show edits', async () => {
      const reply = supportReplyFromTopic({ message_id: 100, text: 'Edited' } as Message);

      await expect(editSupportReply(webVisitor, reply, record)).resolves.toBeUndefined();

      expect(telegramEdit).not.toHaveBeenCalled();
    });

    it('should rethrow a channel failure', async () => {
      const error = new Error('Message to edit not found');
      telegramEdit.mockRejectedValue(error);

      await expect(editSupportReply(telegramVisitor, textReply, recordWithDm)).rejects.toBe(error);
    });
  });
});
