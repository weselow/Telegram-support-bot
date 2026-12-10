import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { GrammyError } from 'grammy';
import type { Message } from 'grammy/types';
import type { MessageMap, MediaType, Project, User } from '../../generated/prisma/client.js';
import { messages } from '../../config/messages.js';
import type { SupportReply } from '../types.js';
import { telegramVisitor } from '../telegram-visitor.js';

// Бот проекта посетителя берётся из реестра; у каждого проекта свой
vi.mock('../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
}));

// Тексты посетителя читает настоящий visitor-texts.service: подменена только база
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

type TelegramApi = {
  sendMessage: Mock;
  sendPhoto: Mock;
  sendVideo: Mock;
  sendDocument: Mock;
  sendVoice: Mock;
  sendAudio: Mock;
  sendVideoNote: Mock;
  sendSticker: Mock;
  sendAnimation: Mock;
  sendContact: Mock;
  sendLocation: Mock;
  editMessageText: Mock;
  editMessageCaption: Mock;
};

type MediaMethod = Exclude<
  keyof TelegramApi,
  'sendMessage' | 'sendContact' | 'sendLocation' | 'editMessageText' | 'editMessageCaption'
>;

const SENDERS = [
  'sendMessage',
  'sendPhoto',
  'sendVideo',
  'sendDocument',
  'sendVoice',
  'sendAudio',
  'sendVideoNote',
  'sendSticker',
  'sendAnimation',
  'sendContact',
  'sendLocation',
] as const satisfies readonly (keyof TelegramApi)[];

const RESOLVE_BUTTON = {
  reply_markup: expect.objectContaining({
    inline_keyboard: [
      [
        expect.objectContaining({
          text: '✅ Спасибо, вопрос решён',
          callback_data: 'resolve:user-1',
        }),
      ],
    ],
  }),
};

const WITH_CAPTION_AND_BUTTON = [{ caption: 'Look', reply_markup: expect.any(Object) }];

/**
 * Ожидаемые аргументы вызова API после чата и файла. Опции получает каждое вложение:
 * у голосового, кружка и стикера они пустые, пока ответ не привязан к сообщению посетителя.
 */
const MEDIA_CASES: {
  label: string;
  mediaType: MediaType;
  method: MediaMethod;
  fileId: string;
  message: Partial<Message>;
  otherArgs: unknown[];
}[] = [
  {
    label: 'photo',
    mediaType: 'IMAGE',
    method: 'sendPhoto',
    fileId: 'photo-large',
    message: {
      message_id: 101,
      photo: [
        { file_id: 'photo-small', file_unique_id: 'p1', width: 100, height: 100 },
        { file_id: 'photo-large', file_unique_id: 'p2', width: 800, height: 600 },
      ],
      caption: 'Look',
    },
    otherArgs: WITH_CAPTION_AND_BUTTON,
  },
  {
    label: 'video',
    mediaType: 'VIDEO',
    method: 'sendVideo',
    fileId: 'video-1',
    message: {
      message_id: 102,
      video: { file_id: 'video-1', file_unique_id: 'v1', width: 1, height: 1, duration: 5 },
      caption: 'Look',
    },
    otherArgs: WITH_CAPTION_AND_BUTTON,
  },
  {
    label: 'document',
    mediaType: 'DOCUMENT',
    method: 'sendDocument',
    fileId: 'doc-1',
    message: {
      message_id: 103,
      document: { file_id: 'doc-1', file_unique_id: 'd1' },
      caption: 'Look',
    },
    otherArgs: WITH_CAPTION_AND_BUTTON,
  },
  {
    label: 'audio',
    mediaType: 'AUDIO',
    method: 'sendAudio',
    fileId: 'audio-1',
    message: {
      message_id: 104,
      audio: { file_id: 'audio-1', file_unique_id: 'a1', duration: 9 },
      caption: 'Look',
    },
    otherArgs: WITH_CAPTION_AND_BUTTON,
  },
  {
    label: 'animation',
    mediaType: 'ANIMATION',
    method: 'sendAnimation',
    fileId: 'anim-1',
    message: {
      message_id: 105,
      animation: {
        file_id: 'anim-1',
        file_unique_id: 'an1',
        width: 1,
        height: 1,
        duration: 2,
      },
      caption: 'Look',
    },
    otherArgs: WITH_CAPTION_AND_BUTTON,
  },
  {
    label: 'voice message',
    mediaType: 'VOICE',
    method: 'sendVoice',
    fileId: 'voice-1',
    message: {
      message_id: 106,
      voice: { file_id: 'voice-1', file_unique_id: 'v1', duration: 10 },
    },
    otherArgs: [{}],
  },
  {
    label: 'video note',
    mediaType: 'VIDEO_NOTE',
    method: 'sendVideoNote',
    fileId: 'note-1',
    message: {
      message_id: 107,
      video_note: { file_id: 'note-1', file_unique_id: 'n1', length: 1, duration: 4 },
    },
    otherArgs: [{}],
  },
  {
    label: 'sticker',
    mediaType: 'STICKER',
    method: 'sendSticker',
    fileId: 'sticker-1',
    message: {
      message_id: 108,
      sticker: {
        file_id: 'sticker-1',
        file_unique_id: 's1',
        type: 'regular',
        width: 512,
        height: 512,
        is_animated: false,
        is_video: false,
      },
    },
    otherArgs: [{}],
  },
];

const VISITOR: User = {
  id: 'user-1',
  projectId: 1,
  tgUserId: 123456n,
  tgUsername: null,
  tgFirstName: 'Иван',
  webSessionId: null,
  topicId: 342,
  cardMessageId: null,
  status: 'IN_PROGRESS',
  phone: null,
  sourceUrl: null,
  sourceCity: null,
  sourceIp: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};

const RECORD: MessageMap = {
  id: 'msg-1',
  userId: 'user-1',
  dmMessageId: 999,
  topicMessageId: 100,
  direction: 'SUPPORT_TO_USER',
  channel: 'TELEGRAM',
  text: 'Hello user',
  mediaFileId: null,
  mediaType: null,
  mediaDuration: null,
  createdAt: new Date('2026-12-10T08:30:00Z'),
};

/** Проект без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT: Project = {
  id: 1,
  accountId: 1,
  name: 'Магазин',
  publicKey: 'pk_00000000000000000000000000000001',
  timezone: null,
  allowAnyOrigin: false,
  slaFirstReminderMinutes: null,
  slaSecondReminderMinutes: null,
  slaEscalationMinutes: null,
  autocloseDays: null,
  escalationTgUserId: null,
  widgetSettings: null,
  texts: null,
  wizardSteps: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};

function createApi(): TelegramApi {
  return {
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
}

describe('telegram-visitor', () => {
  let api: TelegramApi;
  let getProjectBot: Mock;
  let findProject: Mock;
  let warn: Mock;
  let error: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    api = createApi();
    getProjectBot = (await import('../../bot/bot-registry.js')).getProjectBot as Mock;
    getProjectBot.mockReturnValue({ api });
    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue(PROJECT);
    const settingsRepo = await import('../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);
    const { logger } = await import('../../utils/logger.js');
    warn = logger.warn as Mock;
    error = logger.error as Mock;
  });

  describe('deliverReply', () => {
    describe('bot of the visitor project', () => {
      it('should send the reply to a visitor of project 2 with the bot of project 2', async () => {
        const projectTwoApi = createApi();
        projectTwoApi.sendMessage.mockResolvedValue({ message_id: 7 });
        getProjectBot.mockImplementation((projectId: number) =>
          projectId === 2 ? { api: projectTwoApi } : { api }
        );

        const result = await telegramVisitor.deliverReply(
          { ...VISITOR, projectId: 2 },
          { text: 'Ответ' },
          RECORD
        );

        expect(result).toEqual({ delivered: true, messageId: 7 });
        expect(getProjectBot).toHaveBeenCalledWith(2);
        expect(projectTwoApi.sendMessage).toHaveBeenCalledWith(123456, 'Ответ', RESOLVE_BUTTON);
        expect(api.sendMessage).not.toHaveBeenCalled();
      });

      it('should report a failure without throwing when the project bot is not running', async () => {
        getProjectBot.mockReturnValue(null);

        const result = await telegramVisitor.deliverReply(
          { ...VISITOR, projectId: 2 },
          { text: 'Ответ' },
          RECORD
        );

        expect(result).toEqual({ delivered: false, failure: 'bot_not_running' });
        expect(warn).toHaveBeenCalledWith(
          { projectId: 2, userId: 'user-1', action: 'deliverReply' },
          'Project bot is not running, nothing sent to the visitor DM'
        );
      });
    });

    describe('by the topic message', () => {
      it('should send the text with the resolve button and return the dm message id', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 1 });
        const topicMessage: Partial<Message> = { message_id: 100, text: 'Hello user' };
        const reply: SupportReply = { text: 'Hello user', topicMessage: topicMessage as Message };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 1 });
        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Hello user', RESOLVE_BUTTON);
      });

      for (const mediaCase of MEDIA_CASES) {
        it(`should send a ${mediaCase.label} from the topic message`, async () => {
          api[mediaCase.method].mockResolvedValue({ message_id: 2 });
          const reply: SupportReply = {
            text: mediaCase.message.caption ?? '',
            topicMessage: mediaCase.message as Message,
          };

          const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

          expect(result).toEqual({ delivered: true, messageId: 2 });
          expect(api[mediaCase.method]).toHaveBeenCalledWith(
            123456,
            mediaCase.fileId,
            ...mediaCase.otherArgs
          );
        });
      }

      it('should omit the caption when the photo has none', async () => {
        api.sendPhoto.mockResolvedValue({ message_id: 3 });
        const topicMessage: Partial<Message> = {
          message_id: 109,
          photo: [{ file_id: 'photo-large', file_unique_id: 'p2', width: 800, height: 600 }],
        };
        const reply: SupportReply = { text: '', topicMessage: topicMessage as Message };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendPhoto).toHaveBeenCalledWith(123456, 'photo-large', {
          reply_markup: expect.any(Object),
        });
      });

      it('should send a contact', async () => {
        api.sendContact.mockResolvedValue({ message_id: 4 });
        const topicMessage: Partial<Message> = {
          message_id: 110,
          contact: { phone_number: '+79990001122', first_name: 'Иван', user_id: 42 },
        };
        const reply: SupportReply = { text: '', topicMessage: topicMessage as Message };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendContact).toHaveBeenCalledWith(123456, '+79990001122', 'Иван', {});
      });

      it('should send a location', async () => {
        api.sendLocation.mockResolvedValue({ message_id: 5 });
        const topicMessage: Partial<Message> = {
          message_id: 111,
          location: { latitude: 55.7558, longitude: 37.6173 },
        };
        const reply: SupportReply = { text: '', topicMessage: topicMessage as Message };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendLocation).toHaveBeenCalledWith(123456, 55.7558, 37.6173, {});
      });

      it('should report nothing delivered for an unsupported message type', async () => {
        const topicMessage: Partial<Message> = {
          message_id: 112,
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
        };
        const reply: SupportReply = { text: '', topicMessage: topicMessage as Message };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: false });
        for (const method of SENDERS) {
          expect(api[method]).not.toHaveBeenCalled();
        }
        expect(warn).toHaveBeenCalledWith(
          { userId: 'user-1', topicMessageId: 112 },
          'Unsupported message type, not mirrored to user'
        );
      });

      it('should let the Telegram error through to the caller', async () => {
        const blocked = new Error('Forbidden: bot was blocked by the user');
        api.sendMessage.mockRejectedValue(blocked);
        const topicMessage: Partial<Message> = { message_id: 100, text: 'Hello user' };
        const reply: SupportReply = { text: 'Hello user', topicMessage: topicMessage as Message };

        await expect(telegramVisitor.deliverReply(VISITOR, reply, RECORD)).rejects.toThrow(blocked);
      });

      it('should refuse a visitor without a Telegram account', async () => {
        const topicMessage: Partial<Message> = { message_id: 100, text: 'Hello user' };
        const reply: SupportReply = { text: 'Hello user', topicMessage: topicMessage as Message };

        await expect(
          telegramVisitor.deliverReply({ ...VISITOR, tgUserId: null }, reply, RECORD)
        ).rejects.toThrow('Telegram account');
      });
    });

    describe('without the topic message', () => {
      it('should send the text with the resolve button', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 10 });
        const reply: SupportReply = { text: 'Ответ' };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 10 });
        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Ответ', RESOLVE_BUTTON);
      });

      for (const mediaCase of MEDIA_CASES) {
        it(`should send a ${mediaCase.label} attachment by its file id`, async () => {
          api[mediaCase.method].mockResolvedValue({ message_id: 11 });
          const reply: SupportReply = {
            text: mediaCase.message.caption ?? '',
            mediaFileId: mediaCase.fileId,
            mediaType: mediaCase.mediaType,
          };

          const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

          expect(result).toEqual({ delivered: true, messageId: 11 });
          expect(api[mediaCase.method]).toHaveBeenCalledWith(
            123456,
            mediaCase.fileId,
            ...mediaCase.otherArgs
          );
        });
      }

      it('should omit the caption when the attachment has no text', async () => {
        api.sendDocument.mockResolvedValue({ message_id: 12 });
        const reply: SupportReply = { text: '', mediaFileId: 'doc-1', mediaType: 'DOCUMENT' };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendDocument).toHaveBeenCalledWith(123456, 'doc-1', {
          reply_markup: expect.any(Object),
        });
      });

      it('should send only the text when the attachment has no type', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 13 });
        const reply: SupportReply = { text: 'Договор', mediaFileId: 'doc-1' };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 13 });
        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Договор', RESOLVE_BUTTON);
        expect(api.sendDocument).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          { userId: 'user-1', mediaFileId: 'doc-1' },
          'Attachment has no type, not delivered to user'
        );
      });

      it('should report nothing delivered when the reply is empty', async () => {
        const reply: SupportReply = { text: '' };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: false });
        for (const method of SENDERS) {
          expect(api[method]).not.toHaveBeenCalled();
        }
        expect(warn).toHaveBeenCalledWith(
          { userId: 'user-1', topicMessageId: undefined },
          'Unsupported message type, not mirrored to user'
        );
      });

      it('should report nothing delivered for an untyped attachment without text', async () => {
        const reply: SupportReply = { text: '', mediaFileId: 'doc-1' };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: false });
        for (const method of SENDERS) {
          expect(api[method]).not.toHaveBeenCalled();
        }
      });
    });

    describe('as an answer to a visitor message', () => {
      // Сообщение посетителя, на которое сотрудник ответил ответом: в личке у него есть номер
      const ANSWERED_RECORD: MessageMap = {
        ...RECORD,
        id: 'msg-9',
        dmMessageId: 777,
        topicMessageId: 150,
        direction: 'USER_TO_SUPPORT',
        text: 'Не работает вход',
      };

      // Ответ в личке на сообщение 777. Параметр allow_sending_without_reply просит
      // отправить его и без привязки, если посетитель удалил своё сообщение
      const ANSWER_TO_DM_MESSAGE = {
        reply_parameters: { message_id: 777, allow_sending_without_reply: true },
      };

      it('should send the text as an answer to the same message in the DM', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 30 });
        const reply: SupportReply = { text: 'Hello user', replyTo: ANSWERED_RECORD };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 30 });
        expect(api.sendMessage).toHaveBeenCalledWith(
          123456,
          'Hello user',
          expect.objectContaining({
            reply_parameters: expect.objectContaining({ message_id: 777 }),
          })
        );
      });

      it('should answer the same message when the reply goes by the topic message', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 31 });
        const topicMessage: Partial<Message> = { message_id: 200, text: 'Hello user' };
        const reply: SupportReply = {
          text: 'Hello user',
          topicMessage: topicMessage as Message,
          replyTo: ANSWERED_RECORD,
        };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Hello user', {
          reply_markup: expect.any(Object),
          ...ANSWER_TO_DM_MESSAGE,
        });
      });

      it('should send a captioned attachment as an answer to the same message', async () => {
        api.sendPhoto.mockResolvedValue({ message_id: 32 });
        const reply: SupportReply = {
          text: 'Look',
          mediaFileId: 'photo-large',
          mediaType: 'IMAGE',
          replyTo: ANSWERED_RECORD,
        };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendPhoto).toHaveBeenCalledWith(123456, 'photo-large', {
          caption: 'Look',
          reply_markup: expect.any(Object),
          ...ANSWER_TO_DM_MESSAGE,
        });
      });

      it('should send an attachment without caption and button as an answer to the same message', async () => {
        api.sendVoice.mockResolvedValue({ message_id: 33 });
        const topicMessage: Partial<Message> = {
          message_id: 201,
          voice: { file_id: 'voice-1', file_unique_id: 'v1', duration: 10 },
        };
        const reply: SupportReply = {
          text: '',
          topicMessage: topicMessage as Message,
          replyTo: ANSWERED_RECORD,
        };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendVoice).toHaveBeenCalledWith(123456, 'voice-1', ANSWER_TO_DM_MESSAGE);
      });

      it('should send a contact as an answer to the same message', async () => {
        api.sendContact.mockResolvedValue({ message_id: 34 });
        const topicMessage: Partial<Message> = {
          message_id: 202,
          contact: { phone_number: '+79990001122', first_name: 'Иван', user_id: 42 },
        };
        const reply: SupportReply = {
          text: '',
          topicMessage: topicMessage as Message,
          replyTo: ANSWERED_RECORD,
        };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendContact).toHaveBeenCalledWith(
          123456,
          '+79990001122',
          'Иван',
          ANSWER_TO_DM_MESSAGE
        );
      });

      it('should send a location as an answer to the same message', async () => {
        api.sendLocation.mockResolvedValue({ message_id: 35 });
        const topicMessage: Partial<Message> = {
          message_id: 203,
          location: { latitude: 55.7558, longitude: 37.6173 },
        };
        const reply: SupportReply = {
          text: '',
          topicMessage: topicMessage as Message,
          replyTo: ANSWERED_RECORD,
        };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendLocation).toHaveBeenCalledWith(
          123456,
          55.7558,
          37.6173,
          ANSWER_TO_DM_MESSAGE
        );
      });

      it('should ask to send the answer even when the visitor deleted their message', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 36 });
        const reply: SupportReply = { text: 'Hello user', replyTo: ANSWERED_RECORD };

        await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(api.sendMessage).toHaveBeenCalledWith(
          123456,
          'Hello user',
          expect.objectContaining({
            reply_parameters: expect.objectContaining({ allow_sending_without_reply: true }),
          })
        );
      });

      it('should send a plain message when the answered message came from the widget', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 37 });
        const reply: SupportReply = {
          text: 'Hello user',
          replyTo: { ...ANSWERED_RECORD, dmMessageId: null },
        };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 37 });
        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Hello user', {
          reply_markup: expect.any(Object),
        });
      });

      it('should send a plain message when the answered message has no record', async () => {
        api.sendMessage.mockResolvedValue({ message_id: 38 });
        const reply: SupportReply = { text: 'Hello user' };

        const result = await telegramVisitor.deliverReply(VISITOR, reply, RECORD);

        expect(result).toEqual({ delivered: true, messageId: 38 });
        expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Hello user', {
          reply_markup: expect.any(Object),
        });
      });
    });
  });

  describe('editReply', () => {
    it('should replace the text of a delivered text message', async () => {
      api.editMessageText.mockResolvedValue({});
      const reply: SupportReply = { text: 'Новый текст' };

      await telegramVisitor.editReply?.(VISITOR, reply, RECORD);

      expect(api.editMessageText).toHaveBeenCalledWith(123456, 999, 'Новый текст');
      expect(api.editMessageCaption).not.toHaveBeenCalled();
    });

    it('should replace the caption when the new version carries an attachment', async () => {
      api.editMessageCaption.mockResolvedValue({});
      const reply: SupportReply = {
        text: 'Новая подпись',
        mediaFileId: 'photo-1',
        mediaType: 'IMAGE',
      };

      await telegramVisitor.editReply?.(VISITOR, reply, RECORD);

      expect(api.editMessageCaption).toHaveBeenCalledWith(123456, 999, {
        caption: 'Новая подпись',
      });
      expect(api.editMessageText).not.toHaveBeenCalled();
    });

    it('should replace the caption when only the record knows about the attachment', async () => {
      api.editMessageCaption.mockResolvedValue({});
      const reply: SupportReply = { text: 'Новая подпись' };

      await telegramVisitor.editReply?.(VISITOR, reply, { ...RECORD, mediaFileId: 'photo-1' });

      expect(api.editMessageCaption).toHaveBeenCalledWith(123456, 999, {
        caption: 'Новая подпись',
      });
      expect(api.editMessageText).not.toHaveBeenCalled();
    });

    it('should remove the caption when the new version has no text', async () => {
      api.editMessageCaption.mockResolvedValue({});
      const reply: SupportReply = { text: '', mediaFileId: 'photo-1', mediaType: 'IMAGE' };

      await telegramVisitor.editReply?.(VISITOR, reply, RECORD);

      expect(api.editMessageCaption).toHaveBeenCalledWith(123456, 999, { caption: '' });
    });

    it('should touch nothing when the new version has nothing to show', async () => {
      const reply: SupportReply = { text: '' };

      await telegramVisitor.editReply?.(VISITOR, reply, RECORD);

      expect(api.editMessageText).not.toHaveBeenCalled();
      expect(api.editMessageCaption).not.toHaveBeenCalled();
    });

    it('should touch nothing when the record has no dm message', async () => {
      const reply: SupportReply = { text: 'Новый текст' };

      await telegramVisitor.editReply?.(VISITOR, reply, { ...RECORD, dmMessageId: null });

      expect(api.editMessageText).not.toHaveBeenCalled();
      expect(api.editMessageCaption).not.toHaveBeenCalled();
    });

    it('should let the Telegram error through to the caller when the edit is rejected', async () => {
      const rejected = new Error('Bad Request: message to edit not found');
      api.editMessageText.mockRejectedValue(rejected);
      const reply: SupportReply = { text: 'Новый текст' };

      await expect(telegramVisitor.editReply?.(VISITOR, reply, RECORD)).rejects.toBe(rejected);
    });

    it('should let a rejected caption edit through to the caller too', async () => {
      const rejected = new Error('Bad Request: message to edit not found');
      api.editMessageCaption.mockRejectedValue(rejected);
      const reply: SupportReply = { text: 'Новая подпись', mediaFileId: 'photo-1' };

      await expect(telegramVisitor.editReply?.(VISITOR, reply, RECORD)).rejects.toBe(rejected);
    });

    it('should not count "message is not modified" as a failure', async () => {
      const notModified = new GrammyError(
        "Call to 'editMessageText' failed!",
        {
          ok: false,
          error_code: 400,
          description:
            'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message',
        },
        'editMessageText',
        {}
      );
      api.editMessageText.mockRejectedValue(notModified);
      const reply: SupportReply = { text: 'Новый текст' };

      await expect(telegramVisitor.editReply?.(VISITOR, reply, RECORD)).resolves.toBeUndefined();

      expect(error).not.toHaveBeenCalled();
    });

    it('should still throw a Telegram 400 that is not "message is not modified"', async () => {
      const other = new GrammyError(
        "Call to 'editMessageText' failed!",
        { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' },
        'editMessageText',
        {}
      );
      api.editMessageText.mockRejectedValue(other);
      const reply: SupportReply = { text: 'Новый текст' };

      await expect(telegramVisitor.editReply?.(VISITOR, reply, RECORD)).rejects.toBe(other);
    });

    it('should refuse a visitor without a Telegram account', async () => {
      const reply: SupportReply = { text: 'Новый текст' };

      await expect(
        telegramVisitor.editReply?.({ ...VISITOR, tgUserId: null }, reply, RECORD)
      ).rejects.toThrow('Telegram account');
    });

    it('should edit with the bot of the visitor project', async () => {
      const projectTwoApi = createApi();
      projectTwoApi.editMessageText.mockResolvedValue({});
      getProjectBot.mockImplementation((projectId: number) =>
        projectId === 2 ? { api: projectTwoApi } : { api }
      );

      await telegramVisitor.editReply?.({ ...VISITOR, projectId: 2 }, { text: 'Новый' }, RECORD);

      expect(projectTwoApi.editMessageText).toHaveBeenCalledWith(123456, 999, 'Новый');
      expect(api.editMessageText).not.toHaveBeenCalled();
    });

    it('should only warn when the project bot is not running', async () => {
      getProjectBot.mockReturnValue(null);

      await expect(
        telegramVisitor.editReply?.(VISITOR, { text: 'Новый текст' }, RECORD)
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledWith(
        { projectId: 1, userId: 'user-1', action: 'editReply' },
        'Project bot is not running, nothing sent to the visitor DM'
      );
    });
  });

  describe('notifyAutoclosed', () => {
    it('should send the client the autoclose text with the given number of days', async () => {
      api.sendMessage.mockResolvedValue({ message_id: 20 });

      await telegramVisitor.notifyAutoclosed?.({ ...VISITOR, projectId: 2 }, 5);

      expect(api.sendMessage).toHaveBeenCalledWith(
        123456,
        messages.autoclose.client.replace('{days}', '5')
      );
      expect(findProject).toHaveBeenCalledWith(2);
    });

    it('should take the autoclose text from the project of the visitor', async () => {
      api.sendMessage.mockResolvedValue({ message_id: 21 });
      findProject.mockResolvedValue({
        ...PROJECT,
        id: 2,
        publicKey: 'pk_00000000000000000000000000000002',
        texts: { 'autoclose.client': 'Тишина {days} дней — обращение закрыто.' },
      });

      await telegramVisitor.notifyAutoclosed?.({ ...VISITOR, projectId: 2 }, 5);

      expect(api.sendMessage).toHaveBeenCalledWith(123456, 'Тишина 5 дней — обращение закрыто.');
    });

    it('should let the Telegram error through to the caller', async () => {
      const blocked = new Error('Forbidden: bot was blocked by the user');
      api.sendMessage.mockRejectedValue(blocked);

      await expect(telegramVisitor.notifyAutoclosed?.(VISITOR, 7)).rejects.toThrow(blocked);
    });

    it('should refuse a visitor without a Telegram account', async () => {
      const visitor = { ...VISITOR, tgUserId: null };

      await expect(telegramVisitor.notifyAutoclosed?.(visitor, 7)).rejects.toThrow(
        'Telegram account'
      );
    });

    it('should only warn when the project bot is not running', async () => {
      getProjectBot.mockReturnValue(null);

      await expect(telegramVisitor.notifyAutoclosed?.(VISITOR, 7)).resolves.toBeUndefined();

      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        { projectId: 1, userId: 'user-1', action: 'notifyAutoclosed' },
        'Project bot is not running, nothing sent to the visitor DM'
      );
    });
  });

  describe('optional events', () => {
    it('should leave status notices and linking notices to the widget', () => {
      expect(telegramVisitor.notifyStatusChanged).toBeUndefined();
      expect(telegramVisitor.notifyChannelLinked).toBeUndefined();
    });
  });
});
