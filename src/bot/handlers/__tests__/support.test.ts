import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import { GrammyError } from 'grammy';
import type { MessageMap } from '../../../generated/prisma/client.js';
import { supportMessageHandler } from '../support.js';
import { messages } from '../../../config/messages.js';

// Mock dependencies
vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn(), recordTelegramFailure: vi.fn() }));

vi.mock('../../../services/ticket.service.js', () => ({
  findUserByTopicId: vi.fn(),
}));

vi.mock('../../../services/reply.service.js', () => ({
  deliverSupportReply: vi.fn(),
  supportReplyFromTopic: vi.fn(),
}));

vi.mock('../../../services/status.service.js', () => ({
  autoChangeStatus: vi.fn(),
}));

vi.mock('../../../services/sla.service.js', () => ({
  cancelAllSlaTimers: vi.fn(),
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

// Каналы и хранилище заменены и там, где доставка идёт через настоящий сервис
vi.mock('../../../channels/telegram-visitor.js', () => ({
  telegramVisitor: { deliverReply: vi.fn() },
}));

vi.mock('../../../channels/web-visitor.js', () => ({
  webVisitor: { deliverReply: vi.fn() },
}));

vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    createWebMessage: vi.fn(),
    updateDmMessageId: vi.fn(),
    recordDelivery: vi.fn(),
    findByTopicMessageId: vi.fn(),
    createInternalNote: vi.fn(),
  },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1007000000007 };

type MockContext = {
  project: ProjectScope;
  from?: {
    id: number;
    is_bot: boolean;
  };
  message?: {
    message_id: number;
    message_thread_id?: number;
    text?: string;
    caption?: string;
    reply_to_message?: { message_id: number };
  };
  api: {
    sendMessage: Mock;
  };
  reply: Mock;
};

describe('support', () => {
  let mockCtx: MockContext;
  let findUserByTopicId: Mock;
  let deliverSupportReply: Mock;
  let supportReplyFromTopic: Mock;
  let autoChangeStatus: Mock;
  let cancelAllSlaTimers: Mock;
  let captureError: Mock;

  const neutralReply = { text: 'Hello user' };

  const botBlockedError = new GrammyError(
    'Forbidden: bot was blocked by the user',
    {
      ok: false,
      error_code: 403,
      description: 'Forbidden: bot was blocked by the user',
    },
    'sendMessage',
    { chat_id: 999, text: 'test' }
  );

  beforeEach(async () => {
    vi.clearAllMocks();

    const ticketService = await import('../../../services/ticket.service.js');
    const replyService = await import('../../../services/reply.service.js');
    const statusService = await import('../../../services/status.service.js');
    const slaService = await import('../../../services/sla.service.js');
    const sentry = await import('../../../config/sentry.js');

    findUserByTopicId = ticketService.findUserByTopicId as Mock;
    deliverSupportReply = replyService.deliverSupportReply as Mock;
    supportReplyFromTopic = replyService.supportReplyFromTopic as Mock;
    autoChangeStatus = statusService.autoChangeStatus as Mock;
    cancelAllSlaTimers = slaService.cancelAllSlaTimers as Mock;
    captureError = sentry.captureError as Mock;

    supportReplyFromTopic.mockReturnValue(neutralReply);
    deliverSupportReply.mockResolvedValue({
      record: { id: 'map-1' },
      outcomes: [{ channel: 'TELEGRAM', status: 'delivered', messageId: 555 }],
    });

    mockCtx = {
      project: PROJECT,
      from: {
        id: 123456,
        is_bot: false,
      },
      message: {
        message_id: 1,
        message_thread_id: 100,
        text: 'Hello user',
      },
      api: {
        sendMessage: vi.fn(),
      },
      reply: vi.fn().mockResolvedValue({}),
    };
  });

  describe('message filtering', () => {
    it('should ignore messages from bots', async () => {
      mockCtx.from = { id: 123, is_bot: true };

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it('should ignore messages without from field', async () => {
      mockCtx.from = undefined;

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it('should ignore messages without message field', async () => {
      mockCtx.message = undefined;

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it('should ignore messages in General topic (no thread_id)', async () => {
      mockCtx.message = { message_id: 1, text: 'Hello' };

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTopicId).not.toHaveBeenCalled();
    });

    it.each([
      ['text', { text: '// This is internal note' }],
      ['text', { text: '#internal Do not send to user' }],
      ['caption', { caption: '// Internal photo' }],
      ['caption', { caption: '#internal Secret photo' }],
    ])('should save an internal note from %s and not deliver it', async (_kind, content) => {
      findUserByTopicId.mockResolvedValue({ id: 'user-1' });
      mockCtx.from = { id: 42, is_bot: false, first_name: 'Ольга', last_name: 'К' } as never;
      mockCtx.message = { message_id: 5, message_thread_id: 100, ...content };

      await supportMessageHandler(mockCtx as unknown as BotContext);

      const { messageRepository } = await import('../../../db/repositories/message.repository.js');
      expect(messageRepository.createInternalNote).toHaveBeenCalledWith(
        expect.objectContaining({
          topicMessageId: 5,
          authorTgUserId: 42n,
          authorName: 'Ольга К',
          text: content.text ?? content.caption,
        })
      );
      expect(deliverSupportReply).not.toHaveBeenCalled();
    });

    it('should not save a note when no user owns the topic', async () => {
      findUserByTopicId.mockResolvedValue(null);
      mockCtx.message = { message_id: 5, message_thread_id: 100, text: '// note' };

      await supportMessageHandler(mockCtx as unknown as BotContext);

      const { messageRepository } = await import('../../../db/repositories/message.repository.js');
      expect(messageRepository.createInternalNote).not.toHaveBeenCalled();
    });
  });

  describe('user lookup', () => {
    it('should lookup user by topic id', async () => {
      findUserByTopicId.mockResolvedValue(null);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTopicId).toHaveBeenCalledWith(PROJECT.projectId, 100);
    });

    it('should not deliver if user not found', async () => {
      findUserByTopicId.mockResolvedValue(null);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(deliverSupportReply).not.toHaveBeenCalled();
    });
  });

  describe('reply delivery', () => {
    const telegramUser = {
      id: 'user-1',
      tgUserId: BigInt(999),
      webSessionId: null,
      topicId: 100,
    };

    beforeEach(() => {
      findUserByTopicId.mockResolvedValue(telegramUser);
    });

    it('should deliver the reply built from the topic message', async () => {
      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(supportReplyFromTopic).toHaveBeenCalledWith(mockCtx.message);
      expect(deliverSupportReply).toHaveBeenCalledWith(telegramUser, neutralReply);
    });

    it.each([
      [
        'a web-only user',
        { id: 'user-1', tgUserId: null, webSessionId: 'session-1', topicId: 100 },
      ],
      [
        'a user with both channels',
        { id: 'user-1', tgUserId: BigInt(999), webSessionId: 'session-1', topicId: 100 },
      ],
      [
        'a user without channels',
        { id: 'user-1', tgUserId: null, webSessionId: null, topicId: 100 },
      ],
    ])(
      'should hand the reply to the service for %s without checking channels',
      async (_name, user) => {
        findUserByTopicId.mockResolvedValue(user);

        await supportMessageHandler(mockCtx as unknown as BotContext);

        expect(deliverSupportReply).toHaveBeenCalledTimes(1);
        expect(deliverSupportReply).toHaveBeenCalledWith(user, neutralReply);
      }
    );

    it('should cancel SLA timers after reply', async () => {
      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
    });

    it('should cancel SLA timers and stay quiet when no channel had anything to show', async () => {
      deliverSupportReply.mockResolvedValue({
        record: null,
        outcomes: [{ channel: 'TELEGRAM', status: 'notSent' }],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalled();
      expect(mockCtx.reply).not.toHaveBeenCalled();
    });

    it('should not write to the topic when the only channel got the reply', async () => {
      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        telegramUser,
        'SUPPORT_REPLY'
      );
      expect(mockCtx.reply).not.toHaveBeenCalled();
    });

    it('should auto change status on support reply', async () => {
      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        telegramUser,
        'SUPPORT_REPLY'
      );
    });
  });

  describe('answer to a message', () => {
    const telegramUser = {
      id: 'user-1',
      tgUserId: BigInt(999),
      webSessionId: null,
      topicId: 100,
    };

    // Сообщение посетителя в теме: запись, на которую сотрудник ответил ответом
    const visitorRecord = {
      id: 'map-9',
      userId: 'user-1',
      dmMessageId: 777,
      topicMessageId: 150,
      direction: 'USER_TO_SUPPORT',
      channel: 'TELEGRAM',
      text: 'Не работает вход',
      mediaFileId: null,
      mediaType: null,
      mediaDuration: null,
      createdAt: new Date('2026-12-10T09:00:00.000Z'),
    } as MessageMap;

    let findByTopicMessageId: Mock;

    beforeEach(async () => {
      findUserByTopicId.mockResolvedValue(telegramUser);
      const repository = await import('../../../db/repositories/message.repository.js');
      findByTopicMessageId = repository.messageRepository.findByTopicMessageId as Mock;
    });

    it('should bind the reply to the record of the message the operator answered', async () => {
      mockCtx.message = {
        message_id: 5,
        message_thread_id: 100,
        text: 'Hello user',
        reply_to_message: { message_id: 150 },
      };
      findByTopicMessageId.mockResolvedValue(visitorRecord);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findByTopicMessageId).toHaveBeenCalledWith('user-1', 150);
      expect(deliverSupportReply).toHaveBeenCalledWith(telegramUser, {
        text: 'Hello user',
        replyTo: visitorRecord,
      });
    });

    it('should not look for a record when the operator wrote into the topic without answering', async () => {
      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findByTopicMessageId).not.toHaveBeenCalled();
      expect(deliverSupportReply).toHaveBeenCalledWith(telegramUser, { text: 'Hello user' });
    });

    it('should treat a formal answer to the first message of the topic as no answer', async () => {
      mockCtx.message = { ...mockCtx.message, reply_to_message: { message_id: 100 } };

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(findByTopicMessageId).not.toHaveBeenCalled();
      expect(deliverSupportReply).toHaveBeenCalledWith(telegramUser, { text: 'Hello user' });
    });

    it('should deliver a plain message when the answered message has no record', async () => {
      mockCtx.message = { ...mockCtx.message, reply_to_message: { message_id: 150 } };
      findByTopicMessageId.mockResolvedValue(null);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(deliverSupportReply).toHaveBeenCalledWith(telegramUser, { text: 'Hello user' });
      expect(mockCtx.reply).not.toHaveBeenCalled();
      expect(captureError).not.toHaveBeenCalled();
    });

    it('should tell the operator when the record of the answered message cannot be read', async () => {
      mockCtx.message = { ...mockCtx.message, reply_to_message: { message_id: 150 } };
      const error = new Error('Database is down');
      findByTopicMessageId.mockRejectedValue(error);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(deliverSupportReply).not.toHaveBeenCalled();
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.deliveryFailed, {
        message_thread_id: 100,
      });
      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ action: 'deliverSupportReply' })
      );
    });
  });

  describe('delivery through the service', () => {
    const linkedUser = {
      id: 'user-1',
      tgUserId: BigInt(999),
      webSessionId: 'session-1',
      topicId: 100,
    };

    const record = {
      id: 'map-1',
      userId: 'user-1',
      dmMessageId: null,
      topicMessageId: 1,
      createdAt: new Date('2026-12-10T10:00:00.000Z'),
    } as MessageMap;

    let telegramDeliver: Mock;
    let webDeliver: Mock;
    let createWebMessage: Mock;
    let recordDelivery: Mock;

    beforeEach(async () => {
      findUserByTopicId.mockResolvedValue(linkedUser);

      const actual = await vi.importActual<typeof import('../../../services/reply.service.js')>(
        '../../../services/reply.service.js'
      );
      deliverSupportReply.mockImplementation(actual.deliverSupportReply);

      const telegram = await import('../../../channels/telegram-visitor.js');
      const web = await import('../../../channels/web-visitor.js');
      const repository = await import('../../../db/repositories/message.repository.js');
      telegramDeliver = telegram.telegramVisitor.deliverReply as Mock;
      webDeliver = web.webVisitor.deliverReply as Mock;
      createWebMessage = repository.messageRepository.createWebMessage as Mock;
      recordDelivery = repository.messageRepository.recordDelivery as Mock;

      createWebMessage.mockResolvedValue(record);
      recordDelivery.mockImplementation((_id: string, outcome: object) => ({
        ...record,
        ...outcome,
      }));
      telegramDeliver.mockResolvedValue({ delivered: true, messageId: 555 });
      webDeliver.mockResolvedValue({ delivered: true });
    });

    it('should carry the record of the answered message to both channels', async () => {
      // Сообщение посетителя в личке: в теме у него номер 150, в личке — 777
      const answered = {
        ...record,
        id: 'map-9',
        dmMessageId: 777,
        topicMessageId: 150,
      } as MessageMap;
      mockCtx.message = { ...mockCtx.message, reply_to_message: { message_id: 150 } };
      const repository = await import('../../../db/repositories/message.repository.js');
      (repository.messageRepository.findByTopicMessageId as Mock).mockResolvedValue(answered);
      // Личка отправила ответ — сервис дописал её номер в запись истории и передал её виджету
      const recordWithDm = { ...record, dmMessageId: 555 } as MessageMap;
      (repository.messageRepository.updateDmMessageId as Mock).mockResolvedValue(recordWithDm);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      const boundReply = { ...neutralReply, replyTo: answered };
      expect(telegramDeliver).toHaveBeenCalledWith(linkedUser, boundReply, record);
      expect(webDeliver).toHaveBeenCalledWith(linkedUser, boundReply, recordWithDm);
      expect(repository.messageRepository.updateDmMessageId).toHaveBeenCalledWith('map-1', 555);
    });

    it('should give the reply to the widget and tell the operator when the DM is blocked', async () => {
      telegramDeliver.mockRejectedValue(botBlockedError);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(webDeliver).toHaveBeenCalledWith(linkedUser, neutralReply, record);
      expect(recordDelivery).toHaveBeenCalledWith(
        'map-1',
        expect.objectContaining({ deliveryStatus: 'DELIVERED' })
      );
      expect(mockCtx.reply).toHaveBeenCalledWith(
        '// ⚠️ в Telegram не доставлено: посетитель заблокировал бота; в чат на сайте доставлено',
        { message_thread_id: 100 }
      );
      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(captureError).toHaveBeenCalledWith(
        botBlockedError,
        expect.objectContaining({ channel: 'TELEGRAM' })
      );
    });

    it('should mark the reply undelivered and warn the operator when both channels refuse', async () => {
      telegramDeliver.mockRejectedValue(botBlockedError);
      webDeliver.mockRejectedValue(new Error('Socket closed'));

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TELEGRAM: Forbidden: bot was blocked by the user; WEB: Socket closed',
      });
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.botBlocked, {
        message_thread_id: 100,
      });
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });
  });

  describe('delivery refusals', () => {
    const linkedUser = {
      id: 'user-1',
      tgUserId: BigInt(999),
      webSessionId: 'session-1',
      topicId: 100,
    };

    beforeEach(() => {
      findUserByTopicId.mockResolvedValue(linkedUser);
    });

    it('should tell the operator what did not arrive when the DM is blocked and the widget got the reply', async () => {
      deliverSupportReply.mockResolvedValue({
        record: { id: 'map-1' },
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: botBlockedError },
          { channel: 'WEB', status: 'delivered' },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(mockCtx.reply).toHaveBeenCalledWith(
        '// ⚠️ в Telegram не доставлено: посетитель заблокировал бота; в чат на сайте доставлено',
        { message_thread_id: 100 }
      );
      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        linkedUser,
        'SUPPORT_REPLY'
      );
      expect(captureError).not.toHaveBeenCalled();
    });

    it('should tell the operator that the widget did not get the reply when the DM did', async () => {
      deliverSupportReply.mockResolvedValue({
        record: { id: 'map-1' },
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'failed', error: new Error('Socket closed') },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(
        '// ⚠️ в Telegram доставлено; в чат на сайте не доставлено: ошибка отправки',
        { message_thread_id: 100 }
      );
      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        linkedUser,
        'SUPPORT_REPLY'
      );
    });

    it('should warn the operator and leave SLA and status alone when every channel refuses', async () => {
      deliverSupportReply.mockResolvedValue({
        record: null,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: botBlockedError },
          { channel: 'WEB', status: 'failed', error: new Error('Socket closed') },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.botBlocked, {
        message_thread_id: 100,
      });
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should warn about a failed delivery when every channel refuses without the bot being blocked', async () => {
      deliverSupportReply.mockResolvedValue({
        record: null,
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: new Error('Network error') },
          { channel: 'WEB', status: 'failed', error: new Error('Socket closed') },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.deliveryFailed, {
        message_thread_id: 100,
      });
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should notify operator when bot is blocked by user', async () => {
      findUserByTopicId.mockResolvedValue({
        id: 'user-1',
        tgUserId: BigInt(999),
        webSessionId: null,
        topicId: 100,
      });
      deliverSupportReply.mockResolvedValue({
        record: null,
        outcomes: [{ channel: 'TELEGRAM', status: 'failed', error: botBlockedError }],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.botBlocked, {
        message_thread_id: 100,
      });
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should not report a channel that had nothing to show when another channel delivered', async () => {
      deliverSupportReply.mockResolvedValue({
        record: { id: 'map-1' },
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'notSent' },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).not.toHaveBeenCalled();
      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        linkedUser,
        'SUPPORT_REPLY'
      );
    });

    it('should not report the widget being offline as a refusal', async () => {
      deliverSupportReply.mockResolvedValue({
        record: { id: 'map-1' },
        outcomes: [
          { channel: 'TELEGRAM', status: 'delivered', messageId: 555 },
          { channel: 'WEB', status: 'delivered' },
        ],
      });

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).not.toHaveBeenCalled();
      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        linkedUser,
        'SUPPORT_REPLY'
      );
    });
  });

  describe('service failure', () => {
    const mockUser = {
      id: 'user-1',
      tgUserId: BigInt(999),
      topicId: 100,
    };

    beforeEach(() => {
      findUserByTopicId.mockResolvedValue(mockUser);
    });

    it('should notify operator on delivery failure', async () => {
      const error = new Error('Database is down');
      deliverSupportReply.mockRejectedValue(error);

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.support.deliveryFailed, {
        message_thread_id: 100,
      });
      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ action: 'deliverSupportReply' })
      );
    });

    it('should not cancel SLA timers or change status when the service fails', async () => {
      deliverSupportReply.mockRejectedValue(new Error('Database is down'));

      await supportMessageHandler(mockCtx as unknown as BotContext);

      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should not throw when notification reply fails', async () => {
      deliverSupportReply.mockRejectedValue(new Error('Database is down'));
      mockCtx.reply.mockRejectedValue(new Error('Reply also failed'));

      await expect(supportMessageHandler(mockCtx as unknown as BotContext)).resolves.not.toThrow();
    });

    it('should not throw when the note about a partial delivery cannot be sent', async () => {
      const notifyError = new Error('Reply also failed');
      findUserByTopicId.mockResolvedValue({
        id: 'user-1',
        tgUserId: BigInt(999),
        webSessionId: 'session-1',
        topicId: 100,
      });
      deliverSupportReply.mockResolvedValue({
        record: { id: 'map-1' },
        outcomes: [
          { channel: 'TELEGRAM', status: 'failed', error: new Error('Forbidden: bot was blocked') },
          { channel: 'WEB', status: 'delivered' },
        ],
      });
      mockCtx.reply.mockRejectedValue(notifyError);

      await expect(supportMessageHandler(mockCtx as unknown as BotContext)).resolves.not.toThrow();

      expect(captureError).toHaveBeenCalledWith(
        notifyError,
        expect.objectContaining({ action: 'notifyPartialDelivery' })
      );
    });
  });
});
