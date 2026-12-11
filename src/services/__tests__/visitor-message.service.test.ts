import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Message } from 'grammy/types';
import type { User } from '../../generated/prisma/client.js';
import {
  acceptVisitorMessage,
  recordUnshownVisitorMessage,
  visitorMessageFromTelegram,
  type VisitorMessage,
} from '../visitor-message.service.js';

vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn(), recordTelegramFailure: vi.fn() }));

vi.mock('../message.service.js', () => ({
  showToSupport: vi.fn(),
}));

vi.mock('../status.service.js', () => ({
  reopenTicket: vi.fn(),
  autoChangeStatus: vi.fn(),
}));

vi.mock('../autoclose.service.js', () => ({
  cancelAutocloseTimer: vi.fn(),
}));

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    create: vi.fn(),
    createWebMessage: vi.fn(),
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

const desk = { api: { sendMessage: vi.fn() } as never, projectId: 1, groupId: -1009876543210 };

describe('visitor-message.service', () => {
  let showToSupport: Mock;
  let reopenTicket: Mock;
  let autoChangeStatus: Mock;
  let cancelAutocloseTimer: Mock;
  let messageRepository: { create: Mock; createWebMessage: Mock };
  let captureError: Mock;

  const visitor = {
    id: 'user-1',
    topicId: 342,
    status: 'IN_PROGRESS',
    webSessionId: null,
    tgUserId: BigInt(123456),
  } as unknown as User;

  const record = {
    id: 'map-1',
    createdAt: new Date('2026-12-10T10:00:00.000Z'),
  };

  const webText: VisitorMessage = { channel: 'WEB', text: 'Здравствуйте' };

  beforeEach(async () => {
    vi.clearAllMocks();

    const messageService = await import('../message.service.js');
    showToSupport = messageService.showToSupport as Mock;

    const statusService = await import('../status.service.js');
    reopenTicket = statusService.reopenTicket as Mock;
    autoChangeStatus = statusService.autoChangeStatus as Mock;

    const autocloseService = await import('../autoclose.service.js');
    cancelAutocloseTimer = autocloseService.cancelAutocloseTimer as Mock;

    const repo = await import('../../db/repositories/message.repository.js');
    messageRepository = repo.messageRepository as unknown as typeof messageRepository;
    captureError = (await import('../../config/sentry.js')).captureError as Mock;

    reopenTicket.mockResolvedValue(false);
    showToSupport.mockResolvedValue({ topicMessageId: 700 });
    messageRepository.create.mockResolvedValue(record);
    messageRepository.createWebMessage.mockResolvedValue(record);
    autoChangeStatus.mockResolvedValue({ changed: false });
  });

  describe('visitorMessageFromTelegram', () => {
    it('should take the text of a text message', () => {
      const message = { message_id: 42, text: 'Вопрос' } as Message;

      expect(visitorMessageFromTelegram(message)).toEqual({
        channel: 'TELEGRAM',
        text: 'Вопрос',
        telegramMessage: message,
      });
    });

    it('should take the largest photo and its caption', () => {
      const message = {
        message_id: 43,
        caption: 'Смотрите',
        photo: [
          { file_id: 'small', file_unique_id: 's1', width: 1, height: 1 },
          { file_id: 'large', file_unique_id: 'l1', width: 8, height: 6 },
        ],
      } as Message;

      expect(visitorMessageFromTelegram(message)).toEqual({
        channel: 'TELEGRAM',
        text: 'Смотрите',
        attachment: { fileId: 'large', mediaType: 'IMAGE', duration: undefined },
        telegramMessage: message,
      });
    });

    it('should keep the duration of a voice message', () => {
      const message = {
        message_id: 44,
        voice: { file_id: 'voice-1', file_unique_id: 'v1', duration: 10 },
      } as Message;

      expect(visitorMessageFromTelegram(message).attachment).toEqual({
        fileId: 'voice-1',
        mediaType: 'VOICE',
        duration: 10,
      });
    });

    it('should leave a location without text and attachment', () => {
      const message = {
        message_id: 45,
        location: { latitude: 55.75, longitude: 37.61 },
      } as Message;

      expect(visitorMessageFromTelegram(message)).toEqual({
        channel: 'TELEGRAM',
        text: '',
        telegramMessage: message,
      });
    });
  });

  describe('acceptVisitorMessage', () => {
    it('should reopen the ticket before showing the message to support', async () => {
      reopenTicket.mockResolvedValue(true);

      const result = await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(reopenTicket).toHaveBeenCalledWith(desk, visitor, 342);
      const reopenOrder = reopenTicket.mock.invocationCallOrder[0] ?? 0;
      const showOrder = showToSupport.mock.invocationCallOrder[0] ?? 0;
      expect(reopenOrder).toBeLessThan(showOrder);
      expect(result.reopened).toBe(true);
    });

    it('should say nothing was reopened for an open ticket', async () => {
      const result = await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(result).toEqual({ record, reopened: false });
    });

    it('should show the message to support in the given topic', async () => {
      await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(showToSupport).toHaveBeenCalledWith(desk, visitor, 342, webText);
    });

    it('should record a direct message with its number in the DM', async () => {
      const message = {
        message_id: 42,
        photo: [{ file_id: 'photo-1', file_unique_id: 'p1', width: 1, height: 1 }],
      } as Message;

      await acceptVisitorMessage(desk, visitor, 342, visitorMessageFromTelegram(message));

      expect(messageRepository.create).toHaveBeenCalledWith({
        userId: 'user-1',
        dmMessageId: 42,
        topicMessageId: 700,
        direction: 'USER_TO_SUPPORT',
        channel: 'TELEGRAM',
        text: '[Изображение]',
        mediaFileId: 'photo-1',
        mediaType: 'IMAGE',
        mediaDuration: undefined,
        deliveryStatus: 'DELIVERED',
        deliveryError: null,
      });
      expect(messageRepository.createWebMessage).not.toHaveBeenCalled();
    });

    it('should record a widget message without a DM number', async () => {
      await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: 700,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Здравствуйте',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
        deliveryStatus: 'DELIVERED',
        deliveryError: null,
      });
      expect(messageRepository.create).not.toHaveBeenCalled();
    });

    it('should record an uploaded document with its name and the file Telegram gave it', async () => {
      showToSupport.mockResolvedValue({ topicMessageId: 701, mediaFileId: 'file-abc' });

      await acceptVisitorMessage(desk, visitor, 342, {
        channel: 'WEB',
        text: '',
        attachment: { content: Buffer.from('x'), fileName: 'report.pdf', mediaType: 'DOCUMENT' },
      });

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          topicMessageId: 701,
          text: '📎 report.pdf',
          mediaFileId: 'file-abc',
          mediaType: 'DOCUMENT',
        })
      );
    });

    it('should record an uploaded image without text', async () => {
      showToSupport.mockResolvedValue({ topicMessageId: 702, mediaFileId: 'large' });

      await acceptVisitorMessage(desk, visitor, 342, {
        channel: 'WEB',
        text: '',
        attachment: { content: Buffer.from('x'), fileName: 'photo.jpg', mediaType: 'IMAGE' },
      });

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: '', mediaFileId: 'large', mediaType: 'IMAGE' })
      );
    });

    it('should cancel the autoclose timer when the client was awaited', async () => {
      const waiting = { ...visitor, status: 'WAITING_CLIENT' } as User;

      await acceptVisitorMessage(desk, waiting, 342, webText);

      expect(cancelAutocloseTimer).toHaveBeenCalledWith('user-1', 342);
    });

    it('should not touch the autoclose timer for a ticket in progress', async () => {
      await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(cancelAutocloseTimer).not.toHaveBeenCalled();
    });

    it('should change the status after the message is recorded', async () => {
      await acceptVisitorMessage(desk, visitor, 342, webText);

      expect(autoChangeStatus).toHaveBeenCalledWith(desk, visitor, 'CLIENT_REPLY');
      const recordOrder = messageRepository.createWebMessage.mock.invocationCallOrder[0] ?? 0;
      const statusOrder = autoChangeStatus.mock.invocationCallOrder[0] ?? 0;
      expect(recordOrder).toBeLessThan(statusOrder);
    });

    it('should neither record nor change the status when support cannot be shown the message', async () => {
      reopenTicket.mockResolvedValue(true);
      showToSupport.mockResolvedValue(null);
      const waiting = { ...visitor, status: 'WAITING_CLIENT' } as User;

      const result = await acceptVisitorMessage(desk, waiting, 342, webText);

      expect(result).toEqual({ record: null, reopened: true });
      expect(messageRepository.createWebMessage).not.toHaveBeenCalled();
      expect(cancelAutocloseTimer).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should let a failure to show the message through to the caller', async () => {
      showToSupport.mockRejectedValue(new Error('Telegram unavailable'));

      await expect(acceptVisitorMessage(desk, visitor, 342, webText)).rejects.toThrow(
        'Telegram unavailable'
      );
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should record a message support was not shown as undelivered, with the reason', async () => {
      showToSupport.mockRejectedValue(new Error('Bad Request: message thread not found'));

      await expect(acceptVisitorMessage(desk, visitor, 342, webText)).rejects.toThrow();

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: undefined,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Здравствуйте',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Bad Request: message thread not found',
      });
    });

    it('should keep the file of an undelivered direct message so it can be sent again', async () => {
      showToSupport.mockRejectedValue(new Error('Forbidden: bot was kicked'));
      const message = {
        message_id: 43,
        voice: { file_id: 'voice-1', file_unique_id: 'v1', duration: 7 },
      } as Message;

      await expect(
        acceptVisitorMessage(desk, visitor, 342, visitorMessageFromTelegram(message))
      ).rejects.toThrow();

      expect(messageRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          dmMessageId: 43,
          topicMessageId: undefined,
          mediaFileId: 'voice-1',
          mediaType: 'VOICE',
          mediaDuration: 7,
          deliveryStatus: 'FAILED',
          deliveryError: 'TOPIC: Forbidden: bot was kicked',
        })
      );
    });

    it('should record an upload that never reached Telegram without a file', async () => {
      showToSupport.mockRejectedValue(new Error('Request Entity Too Large'));

      await expect(
        acceptVisitorMessage(desk, visitor, 342, {
          channel: 'WEB',
          text: '',
          attachment: { content: Buffer.from('x'), fileName: 'big.pdf', mediaType: 'DOCUMENT' },
        })
      ).rejects.toThrow();

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '📎 big.pdf',
          mediaFileId: undefined,
          mediaType: 'DOCUMENT',
          deliveryStatus: 'FAILED',
        })
      );
    });

    it('should pass the original refusal on when the undelivered record cannot be stored', async () => {
      const refusal = new Error('Telegram unavailable');
      const dbError = new Error('Database is down');
      showToSupport.mockRejectedValue(refusal);
      messageRepository.createWebMessage.mockRejectedValue(dbError);

      await expect(acceptVisitorMessage(desk, visitor, 342, webText)).rejects.toBe(refusal);

      expect(captureError).toHaveBeenCalledWith(dbError, {
        action: 'recordVisitorMessageFailure',
        userId: 'user-1',
        topicId: 342,
      });
    });

    it.each(['WEB', 'TELEGRAM'] as const)(
      'should record the message as FAILED with the reopening refusal for %s and pass the refusal on',
      async (channel) => {
        const failure = new Error('Тема удалена');
        const closed = { ...visitor, status: 'CLOSED' } as User;
        const message: VisitorMessage =
          channel === 'WEB'
            ? webText
            : visitorMessageFromTelegram({ message_id: 42, text: 'Здравствуйте' } as Message);
        reopenTicket.mockRejectedValue(failure);

        await expect(acceptVisitorMessage(desk, closed, 342, message)).rejects.toBe(failure);

        const create =
          channel === 'WEB' ? messageRepository.createWebMessage : messageRepository.create;
        expect(create).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            userId: 'user-1',
            topicMessageId: undefined,
            channel,
            direction: 'USER_TO_SUPPORT',
            text: 'Здравствуйте',
            deliveryStatus: 'FAILED',
            deliveryError: 'TOPIC: Тема удалена',
            ...(channel === 'TELEGRAM' && { dmMessageId: 42 }),
          })
        );
        expect(showToSupport).not.toHaveBeenCalled();
        expect(autoChangeStatus).not.toHaveBeenCalled();
        expect(cancelAutocloseTimer).not.toHaveBeenCalled();
      }
    );

    it('should keep the original reopening refusal when the FAILED record cannot be stored either', async () => {
      const failure = new Error('Тема удалена');
      const dbError = new Error('База недоступна');
      reopenTicket.mockRejectedValue(failure);
      messageRepository.createWebMessage.mockRejectedValue(dbError);

      await expect(acceptVisitorMessage(desk, visitor, 342, webText)).rejects.toBe(failure);

      expect(captureError).toHaveBeenCalledWith(dbError, {
        action: 'recordVisitorMessageFailure',
        userId: 'user-1',
        topicId: 342,
      });
      expect(showToSupport).not.toHaveBeenCalled();
    });
  });

  describe('recordUnshownVisitorMessage', () => {
    it('should record the message support was not shown as undelivered, with the reason', async () => {
      await recordUnshownVisitorMessage('user-1', webText, new Error('Telegram down'));

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: undefined,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Здравствуйте',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Telegram down',
      });
      expect(messageRepository.create).not.toHaveBeenCalled();
    });

    it('should take the reason by code when the project has no support desk', async () => {
      await recordUnshownVisitorMessage('user-1', webText, 'no_support_desk');

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryStatus: 'FAILED',
          deliveryError: 'TOPIC: no_support_desk',
        })
      );
    });

    it('should not throw when the record cannot be stored, but log and report it', async () => {
      const dbError = new Error('Database is down');
      const { logger } = await import('../../utils/logger.js');
      messageRepository.createWebMessage.mockRejectedValue(dbError);

      await expect(
        recordUnshownVisitorMessage('user-1', webText, new Error('Telegram down'))
      ).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(
        { error: dbError, action: 'recordVisitorMessageFailure', userId: 'user-1' },
        'Failed to record undelivered visitor message'
      );
      expect(captureError).toHaveBeenCalledWith(dbError, {
        action: 'recordVisitorMessageFailure',
        userId: 'user-1',
      });
    });
  });
});
