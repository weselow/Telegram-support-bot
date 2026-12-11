import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { InputFile } from 'grammy';
import type { Message } from 'grammy/types';
import type { MessageMap } from '../../generated/prisma/client.js';
import { showToSupport, editMirroredUserMessage } from '../message.service.js';
import { visitorMessageFromTelegram, type VisitorMessage } from '../visitor-message.service.js';
import { recordTelegramFailure } from '../project-event.service.js';

vi.mock('../project-event.service.js', () => ({ recordTelegramFailure: vi.fn() }));


vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Ядро приёма тянет службы статусов и автозакрытия; здесь нужен только разбор сообщения
vi.mock('../status.service.js', () => ({ reopenTicket: vi.fn(), autoChangeStatus: vi.fn() }));
vi.mock('../autoclose.service.js', () => ({ cancelAutocloseTimer: vi.fn() }));

// Mock repository
vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    create: vi.fn(),
    findByDmMessageId: vi.fn(),
  },
}));

const mockApi = {
  sendMessage: vi.fn(),
  sendPhoto: vi.fn(),
  sendVideo: vi.fn(),
  sendDocument: vi.fn(),
  sendVoice: vi.fn(),
  sendAudio: vi.fn(),
  sendVideoNote: vi.fn(),
  sendSticker: vi.fn(),
  sendAnimation: vi.fn(),
  sendContact: vi.fn(),
  sendLocation: vi.fn(),
  editMessageText: vi.fn(),
  editMessageCaption: vi.fn(),
};

/** Группа поддержки проекта посетителя — не из окружения, а со стола поддержки */
const PROJECT_GROUP_ID = -1009876543210;
const desk = { api: mockApi as never, projectId: 7, groupId: PROJECT_GROUP_ID };

describe('message.service', () => {
  let messageRepository: {
    create: Mock;
    findByDmMessageId: Mock;
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const repo = await import('../../db/repositories/message.repository.js');
    messageRepository = repo.messageRepository as typeof messageRepository;
  });

  describe('showToSupport', () => {
    const tgVisitor = { webSessionId: null };
    const linkedVisitor = { webSessionId: 'session-1' };

    it('should record a failed send to the support topic and rethrow', async () => {
      const failure = new Error('Telegram unavailable');
      mockApi.sendMessage.mockRejectedValueOnce(failure);
      await expect(showToSupport(desk, tgVisitor, 50, { channel: 'TELEGRAM', text: 'Привет' }))
        .rejects.toBe(failure);
      expect(recordTelegramFailure).toHaveBeenCalledWith(7, failure, 'group');
    });

    function fromTelegram(message: Partial<Message>): VisitorMessage {
      return visitorMessageFromTelegram(message as Message);
    }

    it('should show a text message in the topic as it is', async () => {
      mockApi.sendMessage.mockResolvedValue({ message_id: 100 });

      const shown = await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({ message_id: 1, text: 'Hello support' })
      );

      expect(shown).toEqual({ topicMessageId: 100 });
      expect(mockApi.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'Hello support', {
        message_thread_id: 50,
      });
    });

    it('should mark a Telegram text with [TG] when the visitor also has the widget', async () => {
      mockApi.sendMessage.mockResolvedValue({ message_id: 100 });

      await showToSupport(
        desk,
        linkedVisitor,
        50,
        fromTelegram({ message_id: 1, text: 'Hello support' })
      );

      expect(mockApi.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[TG] Hello support', {
        message_thread_id: 50,
      });
    });

    it('should always mark a widget text with [WEB]', async () => {
      mockApi.sendMessage.mockResolvedValue({ message_id: 101 });

      await showToSupport(desk, linkedVisitor, 50, { channel: 'WEB', text: 'Hello' });

      expect(mockApi.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[WEB] Hello', {
        message_thread_id: 50,
      });
    });

    it('should answer the topic message the visitor replied to', async () => {
      mockApi.sendMessage.mockResolvedValue({ message_id: 102 });

      await showToSupport(desk, linkedVisitor, 50, {
        channel: 'WEB',
        text: 'Reply text',
        replyTo: { topicMessageId: 77 } as MessageMap,
      });

      expect(mockApi.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[WEB] Reply text', {
        message_thread_id: 50,
        reply_to_message_id: 77,
      });
    });

    it('should show a photo with its caption and no [TG] mark', async () => {
      mockApi.sendPhoto.mockResolvedValue({ message_id: 103 });

      const shown = await showToSupport(
        desk,
        linkedVisitor,
        50,
        fromTelegram({
          message_id: 2,
          photo: [
            { file_id: 'small', file_unique_id: 's1', width: 100, height: 100 },
            { file_id: 'large', file_unique_id: 'l1', width: 800, height: 600 },
          ],
          caption: 'Check this',
        })
      );

      expect(shown).toEqual({ topicMessageId: 103 });
      expect(mockApi.sendPhoto).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'large', {
        message_thread_id: 50,
        caption: 'Check this',
      });
    });

    it('should show a document without a caption when there is none', async () => {
      mockApi.sendDocument.mockResolvedValue({ message_id: 104 });

      await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({ message_id: 3, document: { file_id: 'doc-123', file_unique_id: 'd1' } })
      );

      expect(mockApi.sendDocument).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'doc-123', {
        message_thread_id: 50,
      });
    });

    it('should show a voice message without its caption', async () => {
      mockApi.sendVoice.mockResolvedValue({ message_id: 105 });

      await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({
          message_id: 4,
          voice: { file_id: 'voice-123', file_unique_id: 'v1', duration: 10 },
          caption: 'не уйдёт',
        })
      );

      expect(mockApi.sendVoice).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'voice-123', {
        message_thread_id: 50,
      });
    });

    it('should show a GIF as a document, as Telegram also sends it as one', async () => {
      mockApi.sendDocument.mockResolvedValue({ message_id: 106 });

      await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({
          message_id: 5,
          animation: { file_id: 'anim-1', file_unique_id: 'an1', width: 1, height: 1, duration: 2 },
          document: { file_id: 'anim-doc', file_unique_id: 'ad1' },
        })
      );

      expect(mockApi.sendDocument).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'anim-doc', {
        message_thread_id: 50,
      });
      expect(mockApi.sendAnimation).not.toHaveBeenCalled();
    });

    const mediaTypeCases = [
      { label: 'video', sender: mockApi.sendVideo, message: { video: { file_id: 'f' } } },
      { label: 'audio', sender: mockApi.sendAudio, message: { audio: { file_id: 'f' } } },
      { label: 'video note', sender: mockApi.sendVideoNote, message: { video_note: { file_id: 'f' } } },
      { label: 'sticker', sender: mockApi.sendSticker, message: { sticker: { file_id: 'f' } } },
      { label: 'animation', sender: mockApi.sendAnimation, message: { animation: { file_id: 'f' } } },
    ];

    for (const mediaCase of mediaTypeCases) {
      it(`should show a ${mediaCase.label} by its Telegram file`, async () => {
        mediaCase.sender.mockResolvedValue({ message_id: 300 });

        const shown = await showToSupport(
          desk,
          tgVisitor,
          50,
          fromTelegram({ message_id: 20, ...mediaCase.message } as Partial<Message>)
        );

        expect(shown).toEqual({ topicMessageId: 300 });
        expect(mediaCase.sender).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'f', {
          message_thread_id: 50,
        });
      });
    }

    it('should show a location from the Telegram message', async () => {
      mockApi.sendLocation.mockResolvedValue({ message_id: 107 });

      const shown = await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({ message_id: 6, location: { latitude: 55.7558, longitude: 37.6173 } })
      );

      expect(shown).toEqual({ topicMessageId: 107 });
      expect(mockApi.sendLocation).toHaveBeenCalledWith(PROJECT_GROUP_ID, 55.7558, 37.6173, {
        message_thread_id: 50,
      });
    });

    it('should show a contact from the Telegram message', async () => {
      mockApi.sendContact.mockResolvedValue({ message_id: 108 });

      await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({
          message_id: 7,
          contact: { phone_number: '+79990000000', first_name: 'Иван' },
        })
      );

      expect(mockApi.sendContact).toHaveBeenCalledWith(PROJECT_GROUP_ID, '+79990000000', 'Иван', {
        message_thread_id: 50,
      });
    });

    it('should upload a widget image as a photo and return its largest file', async () => {
      mockApi.sendPhoto.mockResolvedValue({
        message_id: 401,
        photo: [{ file_id: 'small' }, { file_id: 'large' }],
      });

      const shown = await showToSupport(desk, tgVisitor, 50, {
        channel: 'WEB',
        text: '',
        attachment: { content: Buffer.from('x'), fileName: 'photo.jpg', mediaType: 'IMAGE' },
      });

      expect(shown).toEqual({ topicMessageId: 401, mediaFileId: 'large' });
      expect(mockApi.sendPhoto).toHaveBeenCalledWith(PROJECT_GROUP_ID, expect.any(InputFile), {
        message_thread_id: 50,
        caption: '[WEB] 📎 photo.jpg',
      });
    });

    it('should upload a widget document as a document and return its file', async () => {
      mockApi.sendDocument.mockResolvedValue({
        message_id: 402,
        document: { file_id: 'file-abc' },
      });

      const shown = await showToSupport(desk, tgVisitor, 50, {
        channel: 'WEB',
        text: '',
        attachment: { content: Buffer.from('x'), fileName: 'report.pdf', mediaType: 'DOCUMENT' },
      });

      expect(shown).toEqual({ topicMessageId: 402, mediaFileId: 'file-abc' });
      expect(mockApi.sendDocument).toHaveBeenCalledWith(PROJECT_GROUP_ID, expect.any(InputFile), {
        message_thread_id: 50,
        caption: '[WEB] 📎 report.pdf',
      });
    });

    it('should show nothing for an unsupported message type', async () => {
      const shown = await showToSupport(
        desk,
        tgVisitor,
        50,
        fromTelegram({
          message_id: 8,
          poll: {
            id: 'poll-1',
            question: 'Test?',
            options: [],
            total_voter_count: 0,
            is_closed: false,
            is_anonymous: true,
            type: 'regular',
            allows_multiple_answers: false,
          },
        })
      );

      expect(shown).toBeNull();
      expect(mockApi.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('editMirroredUserMessage', () => {
    it('should edit text message in topic', async () => {
      const editedMessage: Partial<Message> = {
        message_id: 1,
        text: 'Edited text',
      };
      messageRepository.findByDmMessageId.mockResolvedValue({
        topicMessageId: 100,
      });
      mockApi.editMessageText.mockResolvedValue({});

      const result = await editMirroredUserMessage(desk, editedMessage as Message, 'user-1');

      expect(result).toBe(true);
      expect(mockApi.editMessageText).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        100,
        'Edited text'
      );
    });

    it('should edit caption in topic', async () => {
      const editedMessage: Partial<Message> = {
        message_id: 2,
        caption: 'New caption',
      };
      messageRepository.findByDmMessageId.mockResolvedValue({
        topicMessageId: 101,
      });
      mockApi.editMessageCaption.mockResolvedValue({});

      const result = await editMirroredUserMessage(desk, editedMessage as Message, 'user-1');

      expect(result).toBe(true);
      expect(mockApi.editMessageCaption).toHaveBeenCalledWith(PROJECT_GROUP_ID, 101, {
        caption: 'New caption',
      });
    });

    it('should return false when no mapping found', async () => {
      const editedMessage: Partial<Message> = {
        message_id: 999,
        text: 'Edited',
      };
      messageRepository.findByDmMessageId.mockResolvedValue(null);

      const result = await editMirroredUserMessage(desk, editedMessage as Message, 'user-1');

      expect(result).toBe(false);
      expect(mockApi.editMessageText).not.toHaveBeenCalled();
    });

    it('should return false on API error', async () => {
      const editedMessage: Partial<Message> = {
        message_id: 1,
        text: 'Edited',
      };
      messageRepository.findByDmMessageId.mockResolvedValue({
        topicMessageId: 100,
      });
      mockApi.editMessageText.mockRejectedValue(new Error('Message not found'));

      const result = await editMirroredUserMessage(desk, editedMessage as Message, 'user-1');

      expect(result).toBe(false);
    });
  });
});
