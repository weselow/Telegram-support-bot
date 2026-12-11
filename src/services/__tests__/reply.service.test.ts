import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Message } from 'grammy/types';
import type { MessageMap, User } from '../../generated/prisma/client.js';
import { GrammyError } from 'grammy';
import {
  deliverRecordedReply,
  deliverSupportReply,
  editSupportReply,
  supportReplyFromTopic,
} from '../reply.service.js';
import { recordTelegramFailure } from '../project-event.service.js';

vi.mock('../project-event.service.js', () => ({ recordTelegramFailure: vi.fn() }));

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
    recordDelivery: vi.fn(),
    deleteById: vi.fn(),
  },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('reply.service', () => {
  let telegramDeliver: Mock;
  let telegramEdit: Mock;
  let webDeliver: Mock;
  let createWebMessage: Mock;
  let updateDmMessageId: Mock;
  let recordDelivery: Mock;
  let deleteById: Mock;
  let captureError: Mock;
  let logError: Mock;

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
    projectId: 1,
    tgUserId: BigInt(999),
    webSessionId: 'session-1',
    topicId: 342,
  } as User;

  const telegramVisitor = {
    id: 'user-1',
    projectId: 1,
    tgUserId: BigInt(999),
    webSessionId: null,
    topicId: 342,
  } as User;
  const webVisitor = {
    id: 'user-1',
    tgUserId: null,
    webSessionId: 'session-1',
    topicId: 342,
  } as User;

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
    recordDelivery = repo.messageRepository.recordDelivery as Mock;
    deleteById = repo.messageRepository.deleteById as Mock;
    captureError = sentry.captureError as Mock;
    logError = (await import('../../utils/logger.js')).logger.error as Mock;

    createWebMessage.mockResolvedValue(record);
    updateDmMessageId.mockResolvedValue(recordWithDm);
    // Отметка доставки возвращает запись как есть: исход проверяется по аргументам вызова
    recordDelivery.mockImplementation(() =>
      Promise.resolve(updateDmMessageId.mock.calls.length > 0 ? recordWithDm : record)
    );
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
        deliveryStatus: 'PENDING',
        deliveryStartedAt: expect.any(Date),
      });
      expect(telegramDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, recordWithDm);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result).toEqual({
        record: recordWithDm,
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'delivered' },
        ],
      });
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
      expect(result).toEqual({
        record: recordWithDm,
        outcomes: [{ channel: 'TELEGRAM', status: 'delivered', messageId: 555 }],
      });
    });

    it('should keep the record without a DM number for a web-only visitor', async () => {
      const result = await deliverSupportReply(webVisitor, textReply);

      expect(telegramDeliver).not.toHaveBeenCalled();
      expect(webDeliver).toHaveBeenCalledWith(webVisitor, textReply, record);
      expect(updateDmMessageId).not.toHaveBeenCalled();
      expect(result).toEqual({ record, outcomes: [{ channel: 'WEB', status: 'delivered' }] });
    });

    it('should take the widget result without a message number as delivered, not as a refusal', async () => {
      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(captureError).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
      expect(result.record).toEqual(recordWithDm);
      expect(result.outcomes).toEqual([
        { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
        { channel: 'WEB', status: 'delivered' },
      ]);
    });

    it('should hand the record of the answered message to every channel unchanged', async () => {
      // Сотрудник ответил на сообщение посетителя: личка берёт из записи номер в личке, виджет — id
      const answered = { ...record, id: 'map-9', dmMessageId: 777, topicMessageId: 150 };
      const reply = { ...textReply, replyTo: answered };

      await deliverSupportReply(linkedVisitor, reply);

      expect(telegramDeliver).toHaveBeenCalledWith(linkedVisitor, reply, record);
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, reply, recordWithDm);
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

    it('should drop the record without an undelivered mark when no channel had anything to show', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false });
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(recordDelivery).not.toHaveBeenCalled();
      expect(deleteById).toHaveBeenCalledWith('map-1');
      expect(result).toEqual({
        record: null,
        outcomes: [
          { channel: 'TELEGRAM', status: 'notSent' },
          { channel: 'WEB', status: 'notSent' },
        ],
      });
    });

    it('should keep the record when only the widget sent the reply', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(updateDmMessageId).not.toHaveBeenCalled();
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result).toEqual({
        record,
        outcomes: [
          { channel: 'TELEGRAM', status: 'notSent' },
          { channel: 'WEB', status: 'delivered' },
        ],
      });
    });

    it('should keep the record when the DM sent and the widget refused to send', async () => {
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(telegramDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, recordWithDm);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result).toEqual({
        record: recordWithDm,
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'notSent' },
        ],
      });
    });

    it('should not report a channel that has nothing to show as a refusal', async () => {
      const contact = { text: '' };
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, contact);

      expect(captureError).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result.record).toEqual(recordWithDm);
      expect(result.outcomes).toEqual([
        { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
        { channel: 'WEB', status: 'notSent' },
      ]);
    });

    it('should not create a record when the visitor has no channel', async () => {
      const visitor = { id: 'user-1', tgUserId: null, webSessionId: null } as User;

      const result = await deliverSupportReply(visitor, textReply);

      expect(createWebMessage).not.toHaveBeenCalled();
      expect(result).toEqual({ record: null, outcomes: [] });
    });

    it('should deliver to the widget and keep the record when the DM refuses', async () => {
      const error = new Error('Forbidden: bot was blocked by the user');
      telegramDeliver.mockRejectedValue(error);

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(webDeliver).toHaveBeenCalledWith(linkedVisitor, textReply, record);
      expect(recordTelegramFailure).toHaveBeenCalledWith(linkedVisitor.projectId, error, 'visitor');
      expect(updateDmMessageId).not.toHaveBeenCalled();
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result).toEqual({
        record,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error },
          { channel: 'WEB', status: 'delivered' },
        ],
      });
    });

    it('should report a known refusal of the DM as failed, without Sentry', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false, failure: 'bot_not_running' });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(captureError).not.toHaveBeenCalled();
      expect(result).toEqual({
        record,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: 'bot_not_running' },
          { channel: 'WEB', status: 'delivered' },
        ],
      });
    });

    it('should keep the record and report the widget refusal after the DM sent', async () => {
      const error = new Error('Socket closed');
      webDeliver.mockRejectedValue(error);

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(result).toEqual({
        record: recordWithDm,
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'failed', error },
        ],
      });
    });

    it('should mark the record undelivered and report both refusals when no channel delivered', async () => {
      const dmError = new Error('Forbidden: bot was blocked by the user');
      const webError = new Error('Socket closed');
      telegramDeliver.mockRejectedValue(dmError);
      webDeliver.mockRejectedValue(webError);

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(webDeliver).toHaveBeenCalledTimes(1);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'FAILED' })
      );
      expect(result).toEqual({
        record: null,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: dmError },
          { channel: 'WEB', status: 'failed', error: webError },
        ],
      });
    });

    it('should mark the record undelivered when the DM refused and the widget had nothing to show', async () => {
      const error = new Error('Forbidden: bot was blocked by the user');
      telegramDeliver.mockRejectedValue(error);
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'FAILED' })
      );
      expect(result).toEqual({
        record: null,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error },
          { channel: 'WEB', status: 'notSent' },
        ],
      });
    });

    it('should log and capture each refusal with its channel', async () => {
      const dmError = new Error('Forbidden: bot was blocked by the user');
      const webError = new Error('Socket closed');
      telegramDeliver.mockRejectedValue(dmError);
      webDeliver.mockRejectedValue(webError);

      await deliverSupportReply(linkedVisitor, textReply);

      expect(captureError).toHaveBeenCalledTimes(2);
      expect(captureError).toHaveBeenCalledWith(dmError, {
        action: 'deliverReply',
        userId: 'user-1',
        channel: 'TELEGRAM',
        topicId: 342,
      });
      expect(captureError).toHaveBeenCalledWith(webError, {
        action: 'deliverReply',
        userId: 'user-1',
        channel: 'WEB',
        topicId: 342,
      });
      expect(logError).toHaveBeenCalledWith(
        {
          error: dmError,
          action: 'deliverReply',
          userId: 'user-1',
          channel: 'TELEGRAM',
          topicId: 342,
        },
        'Failed to deliver support reply to visitor channel'
      );
      expect(logError).toHaveBeenCalledWith(
        {
          error: webError,
          action: 'deliverReply',
          userId: 'user-1',
          channel: 'WEB',
          topicId: 342,
        },
        'Failed to deliver support reply to visitor channel'
      );
    });

    it('should mark the record undelivered and report the refusal for a Telegram-only visitor', async () => {
      const error = new Error('Forbidden: bot was blocked by the user');
      telegramDeliver.mockRejectedValue(error);

      const result = await deliverSupportReply(telegramVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'FAILED' })
      );
      expect(result).toEqual({
        record: null,
        outcomes: [{ channel: 'TELEGRAM', status: 'failed', error }],
      });
    });

    it('should mark the record undelivered and report the refusal for a web-only visitor', async () => {
      const error = new Error('Socket closed');
      webDeliver.mockRejectedValue(error);

      const result = await deliverSupportReply(webVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'FAILED' })
      );
      expect(result).toEqual({
        record: null,
        outcomes: [{ channel: 'WEB', status: 'failed', error }],
      });
    });

    it('should rethrow when the record cannot be created', async () => {
      const error = new Error('Database is down');
      createWebMessage.mockRejectedValue(error);

      await expect(deliverSupportReply(linkedVisitor, textReply)).rejects.toBe(error);

      expect(telegramDeliver).not.toHaveBeenCalled();
    });

    it('should rethrow when the DM number cannot be stored', async () => {
      const error = new Error('Database is down');
      updateDmMessageId.mockRejectedValue(error);

      await expect(deliverSupportReply(linkedVisitor, textReply)).rejects.toBe(error);

      expect(webDeliver).not.toHaveBeenCalled();
      expect(recordDelivery).not.toHaveBeenCalled();
    });

    it('should keep the delivery result when the outcome cannot be recorded', async () => {
      const dbError = new Error('Database is down');
      recordDelivery.mockRejectedValue(dbError);

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(result.record).toEqual(recordWithDm);
      expect(captureError).toHaveBeenCalledWith(dbError, {
        action: 'recordReplyDelivery',
        recordId: 'map-1',
        userId: 'user-1',
      });
    });

    it('should mark the reply delivered without a reason when every channel got it', async () => {
      await deliverSupportReply(linkedVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledTimes(1);
      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'DELIVERED',
        deliveryError: null,
      });
    });

    it('should mark the reply delivered and name the refused channel when one channel got it', async () => {
      webDeliver.mockRejectedValue(new Error('Socket closed'));

      await deliverSupportReply(linkedVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'DELIVERED',
        deliveryError: 'WEB: Socket closed',
      });
    });

    it('should not name a channel that had nothing to show when the reply was delivered', async () => {
      webDeliver.mockResolvedValue({ delivered: false });

      await deliverSupportReply(linkedVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'DELIVERED',
        deliveryError: null,
      });
    });

    it('should mark the reply undelivered with the reason of each channel', async () => {
      const blocked = new GrammyError(
        'Call to sendMessage failed',
        { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
        'sendMessage',
        {}
      );
      telegramDeliver.mockRejectedValue(blocked);
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverSupportReply(linkedVisitor, textReply);

      expect(result.record).toBeNull();
      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TELEGRAM: Forbidden: bot was blocked by the user; WEB: nothing_to_show',
      });
    });

    it('should record a known refusal by its code', async () => {
      telegramDeliver.mockResolvedValue({ delivered: false, failure: 'bot_not_running' });

      await deliverSupportReply(telegramVisitor, textReply);

      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TELEGRAM: bot_not_running',
      });
    });
  });

  describe('deliverRecordedReply', () => {
    it('should send an existing record and return it with the outcome mark', async () => {
      const marked = { ...record, deliveryStatus: 'DELIVERED' } as MessageMap;
      recordDelivery.mockResolvedValue(marked);

      const result = await deliverRecordedReply(webVisitor, textReply, record);

      expect(createWebMessage).not.toHaveBeenCalled();
      expect(webDeliver).toHaveBeenCalledWith(webVisitor, textReply, record);
      expect(result).toEqual({
        stored: marked,
        outcomes: [{ channel: 'WEB', status: 'delivered' }],
      });
    });

    it('should return the record marked undelivered when no channel got the reply', async () => {
      const marked = { ...record, deliveryStatus: 'FAILED' } as MessageMap;
      webDeliver.mockRejectedValue(new Error('Socket closed'));
      recordDelivery.mockResolvedValue(marked);

      const result = await deliverRecordedReply(webVisitor, textReply, record);

      expect(result.stored).toBe(marked);
      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'WEB: Socket closed',
      });
    });

    it('should leave the record unmarked when no channel had anything to show', async () => {
      webDeliver.mockResolvedValue({ delivered: false });

      const result = await deliverRecordedReply(webVisitor, textReply, record);

      expect(recordDelivery).not.toHaveBeenCalled();
      expect(deleteById).not.toHaveBeenCalled();
      expect(result).toEqual({ stored: record, outcomes: [{ channel: 'WEB', status: 'notSent' }] });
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
