import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Project } from '../../generated/prisma/client.js';
import {
  closeTicket,
  getHistory,
  getStatus,
  initSession,
  linkTelegram,
  processLinkToken,
  sendFile,
  sendMessage,
} from '../web-chat.service.js';
import { messages } from '../../config/messages.js';
import { verifyMediaUrl } from '../../utils/media-url.js';

// Mock dependencies
vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn(), recordTelegramFailure: vi.fn() }));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: {
    findById: vi.fn(),
    findByWebSessionId: vi.fn(),
    createWebUser: vi.fn(),
    updateTopicId: vi.fn(),
    updateStatus: vi.fn(),
    updateSourceUrl: vi.fn(),
    linkTelegramAccount: vi.fn(),
  },
}));

// Тексты посетителя читает настоящий visitor-texts.service: подменена только база
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    getHistory: vi.fn(),
    findById: vi.fn(),
    createWebMessage: vi.fn(),
  },
}));

vi.mock('../../db/repositories/web-link-token.repository.js', () => ({
  webLinkTokenRepository: {
    create: vi.fn(),
    findValidByToken: vi.fn(),
    consume: vi.fn(),
  },
}));

vi.mock('../topic.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../topic.service.js')>()),
  openSupportTicket: vi.fn(),
}));

vi.mock('../sla.service.js', () => ({
  startSlaTimers: vi.fn(),
  cancelAllSlaTimers: vi.fn(),
}));

vi.mock('../status.service.js', () => ({
  autoChangeStatus: vi.fn(),
  reopenTicket: vi.fn(),
}));

vi.mock('../autoclose.service.js', () => ({
  cancelAutocloseTimer: vi.fn(),
}));

vi.mock('../../bot/bot-registry.js', () => ({
  getSupportDesk: vi.fn(),
  getProjectBot: vi.fn(),
}));

/** Подписанный адрес вложения проекта: /api/media/<id>?p=<проект>&e=<срок>&s=<подпись> */
function signedPathOf(fileId: string, projectId: number): RegExp {
  return new RegExp(`^/api/media/${fileId}\\?p=${String(projectId)}&e=\\d+&s=[\\w-]{43}$`);
}

/** Группа поддержки проекта посетителя — со стола поддержки из реестра, не из окружения */
const PROJECT_GROUP_ID = -1009876543210;

vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

/** Проект без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT: Project = {
  id: 1,
  accountId: 1,
  name: 'Сайт',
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

describe('web-chat.service', () => {
  let userRepository: {
    findById: Mock;
    findByWebSessionId: Mock;
    createWebUser: Mock;
    updateTopicId: Mock;
    updateStatus: Mock;
    updateSourceUrl: Mock;
    linkTelegramAccount: Mock;
  };
  let messageRepository: {
    getHistory: Mock;
    findById: Mock;
    createWebMessage: Mock;
  };
  let webLinkTokenRepository: {
    create: Mock;
    findValidByToken: Mock;
    consume: Mock;
  };
  let bot: {
    api: { sendMessage: Mock; sendPhoto: Mock; sendDocument: Mock };
  };
  let desk: { api: typeof bot.api; projectId: number; groupId: number };
  let getSupportDesk: Mock;
  let getProjectBot: Mock;
  let openSupportTicket: Mock;
  let autoChangeStatus: Mock;
  let reopenTicket: Mock;
  let cancelAutocloseTimer: Mock;
  let findProject: Mock;
  let getSettings: Mock;

  const mockUser = {
    id: 'user-1',
    projectId: 1,
    webSessionId: 'session-123',
    tgUserId: null,
    tgUsername: null,
    topicId: null,
    status: 'OPEN',
    sourceUrl: 'https://example.com',
    sourceCity: 'Moscow',
    createdAt: new Date('2025-01-01T00:00:00Z'),
  };

  const openedUser = { ...mockUser, topicId: 200, cardMessageId: 700 };

  const mockMessage = {
    id: 'msg-1',
    userId: 'user-1',
    topicMessageId: 100,
    dmMessageId: null,
    direction: 'USER_TO_SUPPORT',
    channel: 'WEB',
    text: 'Hello',
    createdAt: new Date('2025-01-01T00:00:00Z'),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const userRepo = await import('../../db/repositories/user.repository.js');
    const msgRepo = await import('../../db/repositories/message.repository.js');
    const tokenRepo = await import('../../db/repositories/web-link-token.repository.js');
    const registry = await import('../../bot/bot-registry.js');
    const topicService = await import('../topic.service.js');
    const statusService = await import('../status.service.js');
    const autocloseService = await import('../autoclose.service.js');
    const projectRepo = await import('../../db/repositories/project.repository.js');
    const settingsRepo = await import('../../db/repositories/service-settings.repository.js');

    findProject = projectRepo.projectRepository.findById as Mock;
    getSettings = settingsRepo.serviceSettingsRepository.get as Mock;

    userRepository = userRepo.userRepository as typeof userRepository;
    messageRepository = msgRepo.messageRepository as typeof messageRepository;
    webLinkTokenRepository = tokenRepo.webLinkTokenRepository as typeof webLinkTokenRepository;
    bot = { api: { sendMessage: vi.fn(), sendPhoto: vi.fn(), sendDocument: vi.fn() } };
    desk = { api: bot.api, projectId: 1, groupId: PROJECT_GROUP_ID };
    getSupportDesk = registry.getSupportDesk as Mock;
    getSupportDesk.mockReturnValue(desk);
    getProjectBot = registry.getProjectBot as Mock;
    getProjectBot.mockImplementation((projectId: number) => ({
      botInfo: { username: `project_${String(projectId)}_bot` },
    }));
    openSupportTicket = topicService.openSupportTicket as Mock;
    autoChangeStatus = statusService.autoChangeStatus as Mock;
    reopenTicket = statusService.reopenTicket as Mock;
    cancelAutocloseTimer = autocloseService.cancelAutocloseTimer as Mock;

    autoChangeStatus.mockResolvedValue({
      changed: true,
      oldStatus: 'IN_PROGRESS',
      newStatus: 'IN_PROGRESS',
    });
    reopenTicket.mockResolvedValue(false);
    userRepository.findById.mockResolvedValue({ ...mockUser, topicId: null });
    findProject.mockResolvedValue(PROJECT);
    getSettings.mockResolvedValue(null);
    openSupportTicket.mockResolvedValue({
      visitor: openedUser,
      topicId: 200,
      created: true,
    });
  });

  describe('initSession', () => {
    it('should return existing session when user found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([mockMessage]);

      const result = await initSession('session-123', 1);

      expect(result).toEqual({
        sessionId: 'session-123',
        isNewSession: false,
        hasHistory: true,
        telegramLinked: false,
        status: 'OPEN',
      });
      expect(userRepository.createWebUser).not.toHaveBeenCalled();
    });

    it('should create new session when user not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);
      userRepository.createWebUser.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([]);

      const result = await initSession('session-123', 1, { url: 'https://example.com', city: 'Moscow' });

      expect(result).toEqual({
        sessionId: 'session-123',
        isNewSession: true,
        hasHistory: false,
        telegramLinked: false,
        status: 'OPEN',
      });
      expect(userRepository.createWebUser).toHaveBeenCalledWith({
        projectId: 1,
        webSessionId: 'session-123',
        sourceUrl: 'https://example.com',
        sourceCity: 'Moscow',
      });
    });

    it('should create the visitor in the project of the widget key', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);
      userRepository.createWebUser.mockResolvedValue({ ...mockUser, projectId: 7 });
      messageRepository.getHistory.mockResolvedValue([]);

      await initSession('session-123', 7);

      expect(userRepository.createWebUser).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 7, webSessionId: 'session-123' })
      );
    });

    it('should refuse a session of another project without creating a new one', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);

      await expect(initSession('session-123', 2)).rejects.toThrow(
        'Session belongs to another project'
      );
      expect(userRepository.createWebUser).not.toHaveBeenCalled();
      expect(userRepository.updateSourceUrl).not.toHaveBeenCalled();
    });

    it('should indicate telegramLinked when user has tgUserId', async () => {
      const linkedUser = { ...mockUser, tgUserId: BigInt(123456) };
      userRepository.findByWebSessionId.mockResolvedValue(linkedUser);
      messageRepository.getHistory.mockResolvedValue([]);

      const result = await initSession('session-123', 1);

      expect(result.telegramLinked).toBe(true);
    });

    it('should update source url of an existing user while the topic is not created yet', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      userRepository.updateSourceUrl.mockResolvedValue({
        ...mockUser,
        sourceUrl: 'https://example.com/catalog/item-42',
      });
      messageRepository.getHistory.mockResolvedValue([]);

      await initSession('session-123', 1, { url: 'https://example.com/catalog/item-42', city: 'Moscow' });

      expect(userRepository.updateSourceUrl).toHaveBeenCalledWith(
        'user-1',
        'https://example.com/catalog/item-42'
      );
    });

    it('should keep source url once the topic is created', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: 42 });
      messageRepository.getHistory.mockResolvedValue([]);

      await initSession('session-123', 1, { url: 'https://example.com/catalog/item-42', city: 'Moscow' });

      expect(userRepository.updateSourceUrl).not.toHaveBeenCalled();
    });

    it('should not update source url when the page is the same', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([]);

      await initSession('session-123', 1, { url: 'https://example.com', city: 'Moscow' });

      expect(userRepository.updateSourceUrl).not.toHaveBeenCalled();
    });

    it('should not update source url when the page is unknown', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([]);

      await initSession('session-123', 1);

      expect(userRepository.updateSourceUrl).not.toHaveBeenCalled();
    });
  });

  describe('getHistory', () => {
    it('should return messages with pagination info', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([mockMessage]);

      const result = await getHistory('session-123', { limit: 50 });

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]).toEqual({
        id: 'msg-1',
        text: 'Hello',
        from: 'user',
        channel: 'web',
        timestamp: '2025-01-01T00:00:00.000Z',
      });
      expect(result.hasMore).toBe(false);
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(getHistory('invalid-session')).rejects.toThrow('Session not found');
    });

    it('should indicate hasMore when more messages exist', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      const messages = Array.from({ length: 51 }, (_, i) => ({
        ...mockMessage,
        id: `msg-${i}`,
      }));
      messageRepository.getHistory.mockResolvedValue(messages);

      const result = await getHistory('session-123', { limit: 50 });

      expect(result.messages).toHaveLength(50);
      expect(result.hasMore).toBe(true);
    });

    it('should cap limit at 100', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([]);

      await getHistory('session-123', { limit: 200 });

      expect(messageRepository.getHistory).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ limit: 101 }) // 100 + 1 for hasMore check
      );
    });

    it('should return earliest message id as oldestId without after', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, id: 'msg-3', createdAt: new Date('2025-01-03T00:00:00Z') },
        { ...mockMessage, id: 'msg-2', createdAt: new Date('2025-01-02T00:00:00Z') },
        { ...mockMessage, id: 'msg-1', createdAt: new Date('2025-01-01T00:00:00Z') },
      ]);

      const result = await getHistory('session-123', { limit: 50 });

      expect(result.oldestId).toBe('msg-1');
    });

    it('should return earliest message id as oldestId when fetching after', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, id: 'msg-1', createdAt: new Date('2025-01-01T00:00:00Z') },
        { ...mockMessage, id: 'msg-2', createdAt: new Date('2025-01-02T00:00:00Z') },
        { ...mockMessage, id: 'msg-3', createdAt: new Date('2025-01-03T00:00:00Z') },
      ]);

      const result = await getHistory('session-123', { limit: 50, after: 'msg-0' });

      expect(result.messages.map((m) => m.id)).toEqual(['msg-3', 'msg-2', 'msg-1']);
      expect(result.oldestId).toBe('msg-1');
    });

    it('should return undefined oldestId when there are no messages', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([]);

      const result = await getHistory('session-123', { limit: 50 });

      expect(result.oldestId).toBeUndefined();
    });

    it('should expose an image attachment as imageUrl', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, text: '', mediaFileId: 'photo-1', mediaType: 'IMAGE' },
      ]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.imageUrl).toMatch(signedPathOf('photo-1', 1));
      expect(result.messages[0]?.fileUrl).toBeUndefined();
    });

    it('should sign an attachment url for the project of the visitor', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, projectId: 7 });
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, text: '', mediaFileId: 'AgACAgIAAxkBphoto', mediaType: 'IMAGE' },
      ]);

      const result = await getHistory('session-123');

      const url = new URL(result.messages[0]?.imageUrl ?? '', 'https://support.example');
      expect(
        verifyMediaUrl({
          fileId: 'AgACAgIAAxkBphoto',
          projectId: url.searchParams.get('p'),
          expires: url.searchParams.get('e'),
          signature: url.searchParams.get('s'),
        })
      ).toBe(7);
    });

    it('should expose a voice attachment as voiceUrl with duration', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        {
          ...mockMessage,
          text: '[Голосовое сообщение]',
          mediaFileId: 'voice-1',
          mediaType: 'VOICE',
          mediaDuration: 7,
        },
      ]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.voiceUrl).toMatch(signedPathOf('voice-1', 1));
      expect(result.messages[0]?.voiceDuration).toBe(7);
      expect(result.messages[0]?.imageUrl).toBeUndefined();
    });

    it('should expose a document attachment as fileUrl instead of imageUrl', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, text: '📎 report.pdf', mediaFileId: 'doc-1', mediaType: 'DOCUMENT' },
      ]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.fileUrl).toMatch(signedPathOf('doc-1', 1));
      expect(result.messages[0]?.imageUrl).toBeUndefined();
    });

    it('should expose a video attachment as fileUrl', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, text: '[Видео]', mediaFileId: 'video-1', mediaType: 'VIDEO' },
      ]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.fileUrl).toMatch(signedPathOf('video-1', 1));
      expect(result.messages[0]?.imageUrl).toBeUndefined();
    });

    it('should expose an attachment without a stored type as fileUrl', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([
        { ...mockMessage, text: '[Вложение]', mediaFileId: 'legacy-1', mediaType: null },
      ]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.fileUrl).toMatch(signedPathOf('legacy-1', 1));
      expect(result.messages[0]?.imageUrl).toBeUndefined();
    });

    it('should not expose any attachment url for a plain text message', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([mockMessage]);

      const result = await getHistory('session-123');

      expect(result.messages[0]?.imageUrl).toBeUndefined();
      expect(result.messages[0]?.voiceUrl).toBeUndefined();
      expect(result.messages[0]?.fileUrl).toBeUndefined();
    });
  });

  describe('getStatus', () => {
    it('should return chat status', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      messageRepository.getHistory.mockResolvedValue([mockMessage]);

      const result = await getStatus('session-123');

      expect(result).toEqual({
        ticketId: 'user-1',
        status: 'OPEN',
        telegramLinked: false,
        telegramUsername: undefined,
        createdAt: '2025-01-01T00:00:00.000Z',
        lastMessageAt: '2025-01-01T00:00:00.000Z',
      });
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(getStatus('invalid-session')).rejects.toThrow('Session not found');
    });

    it('should include telegram username when linked', async () => {
      const linkedUser = { ...mockUser, tgUserId: BigInt(123456), tgUsername: 'johndoe' };
      userRepository.findByWebSessionId.mockResolvedValue(linkedUser);
      messageRepository.getHistory.mockResolvedValue([]);

      const result = await getStatus('session-123');

      expect(result.telegramLinked).toBe(true);
      expect(result.telegramUsername).toBe('johndoe');
    });
  });

  describe('sendMessage', () => {
    it('should open the ticket and send the message into its topic for a new user', async () => {
      const userWithoutTopic = { ...mockUser, topicId: null };
      userRepository.findByWebSessionId.mockResolvedValue(userWithoutTopic);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      const result = await sendMessage('session-123', 'Hello support');

      expect(openSupportTicket).toHaveBeenCalledWith(
        desk,
        expect.objectContaining({ visitorKey: 'user-1', topicName: 'Web: session-' })
      );
      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        '[WEB] Hello support',
        { message_thread_id: 200 }
      );
      expect(result.from).toBe('user');
    });

    it('should open the ticket with the Telegram lock key for a linked visitor', async () => {
      const linkedUser = { ...mockUser, tgUserId: 999n, topicId: null };
      userRepository.findByWebSessionId.mockResolvedValue(linkedUser);
      openSupportTicket.mockResolvedValue({
        visitor: { ...linkedUser, topicId: 200 },
        topicId: 200,
        created: true,
      });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello support');

      expect(openSupportTicket).toHaveBeenCalledWith(
        desk,
        expect.objectContaining({ visitorKey: 'tg:999' })
      );
    });

    it('should greet the visitor and ask for the phone when the ticket is opened', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello support');

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: messages.webOnboarding.ticketCreated })
      );
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: messages.webOnboarding.askPhone })
      );
    });

    it('should greet the visitor with the texts of the project of the visitor', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({
        ...mockUser,
        projectId: 2,
        topicId: null,
      });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);
      findProject.mockResolvedValue({
        ...PROJECT,
        id: 2,
        name: 'Магазин',
        publicKey: 'pk_00000000000000000000000000000002',
        texts: { 'webOnboarding.ticketCreated': 'Принято в «{site}»' },
      });

      await sendMessage('session-123', 'Hello support');

      const greetings = messageRepository.createWebMessage.mock.calls
        .map((call) => call[0])
        .filter((data) => data.direction === 'SUPPORT_TO_USER');
      expect(greetings.map((data) => data.text)).toEqual([
        'Принято в «Магазин»',
        messages.webOnboarding.askPhone,
      ]);
      expect(findProject).toHaveBeenCalledWith(2);
    });

    it('should accept the message for the visitor as the opening left it', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello support');

      expect(autoChangeStatus).toHaveBeenCalledWith(desk, openedUser, 'CLIENT_REPLY');
    });

    it('should use existing topic when available', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(openSupportTicket).not.toHaveBeenCalled();
      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        '[WEB] Hello',
        { message_thread_id: 100 }
      );
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(sendMessage('invalid-session', 'Hello')).rejects.toThrow('Session not found');
    });

    it('should include replyTo when valid message found', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      messageRepository.findById.mockResolvedValue({ ...mockMessage, topicMessageId: 50 });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Reply text', 'msg-1');

      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        '[WEB] Reply text',
        { message_thread_id: 100, reply_to_message_id: 50 }
      );
    });

    it('should change status to in progress on client reply', async () => {
      const waitingUser = { ...mockUser, topicId: 100, status: 'WAITING_CLIENT' };
      userRepository.findByWebSessionId.mockResolvedValue(waitingUser);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(autoChangeStatus).toHaveBeenCalledWith(desk, waitingUser, 'CLIENT_REPLY');
    });

    it('should cancel autoclose timer when client was awaited', async () => {
      const waitingUser = { ...mockUser, topicId: 100, status: 'WAITING_CLIENT' };
      userRepository.findByWebSessionId.mockResolvedValue(waitingUser);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(cancelAutocloseTimer).toHaveBeenCalledWith('user-1', 100);
    });

    it('should not cancel autoclose timer for other statuses', async () => {
      const activeUser = { ...mockUser, topicId: 100, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(activeUser);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(cancelAutocloseTimer).not.toHaveBeenCalled();
    });

    it('should reopen closed ticket before sending message', async () => {
      const closedUser = { ...mockUser, topicId: 100, status: 'CLOSED' };
      userRepository.findByWebSessionId.mockResolvedValue(closedUser);
      reopenTicket.mockResolvedValue(true);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello again');

      expect(reopenTicket).toHaveBeenCalledWith(desk, closedUser, 100);

      const reopenOrder = reopenTicket.mock.invocationCallOrder[0] ?? 0;
      const sendOrder = bot.api.sendMessage.mock.invocationCallOrder[0] ?? 0;
      expect(reopenOrder).toBeLessThan(sendOrder);
    });

    it('should store the message as written, without the [WEB] mark', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          topicMessageId: 300,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          text: 'Hello',
        })
      );
    });

    it('should refuse a message that support cannot be shown', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);

      await expect(sendMessage('session-123', '')).rejects.toThrow('not shown to support');
      expect(messageRepository.createWebMessage).not.toHaveBeenCalled();
    });

    it('should send the message even when the ticket was not reopened', async () => {
      const closedUser = { ...mockUser, topicId: 100, status: 'CLOSED' };
      userRepository.findByWebSessionId.mockResolvedValue(closedUser);
      reopenTicket.mockResolvedValue(false);
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello again');

      expect(bot.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(bot.api.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[WEB] Hello again', {
        message_thread_id: 100,
      });
      expect(openSupportTicket).not.toHaveBeenCalled();
    });
  });

  describe('sendFile', () => {
    it('should open the ticket for the first file', async () => {
      const userWithoutTopic = { ...mockUser, topicId: null };
      userRepository.findByWebSessionId.mockResolvedValue(userWithoutTopic);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(openSupportTicket).toHaveBeenCalledWith(
        desk,
        expect.objectContaining({ visitorKey: 'user-1', topicName: 'Web: session-' })
      );
      expect(bot.api.sendDocument).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        expect.anything(),
        expect.objectContaining({ message_thread_id: 200 })
      );
    });

    it('should not open the ticket again when the topic already exists', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(openSupportTicket).not.toHaveBeenCalled();
    });

    it('should change status to in progress on client file', async () => {
      const waitingUser = { ...mockUser, topicId: 100, status: 'WAITING_CLIENT' };
      userRepository.findByWebSessionId.mockResolvedValue(waitingUser);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(cancelAutocloseTimer).toHaveBeenCalledWith('user-1', 100);
      expect(autoChangeStatus).toHaveBeenCalledWith(desk, waitingUser, 'CLIENT_REPLY');
    });

    it('should reopen closed ticket before sending file', async () => {
      const closedUser = { ...mockUser, topicId: 100, status: 'CLOSED' };
      userRepository.findByWebSessionId.mockResolvedValue(closedUser);
      reopenTicket.mockResolvedValue(true);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(reopenTicket).toHaveBeenCalledWith(desk, closedUser, 100);

      const reopenOrder = reopenTicket.mock.invocationCallOrder[0] ?? 0;
      const sendOrder = bot.api.sendDocument.mock.invocationCallOrder[0] ?? 0;
      expect(reopenOrder).toBeLessThan(sendOrder);
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(
        sendFile(
          'invalid-session',
          Buffer.from('content'),
          'report.pdf',
          'application/pdf',
          'document'
        )
      ).rejects.toThrow('Session not found');
    });

    it('should store document media type for an uploaded document', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ mediaFileId: 'file-abc', mediaType: 'DOCUMENT' })
      );
    });

    it('should store image media type for an uploaded image', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendPhoto.mockResolvedValue({
        message_id: 401,
        photo: [{ file_id: 'small' }, { file_id: 'large' }],
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendFile('session-123', Buffer.from('content'), 'photo.jpg', 'image/jpeg', 'image');

      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ mediaFileId: 'large', mediaType: 'IMAGE' })
      );
    });

    it('should show the file name to support and keep it in the history of a document', async () => {
      const userWithTopic = { ...mockUser, topicId: 100 };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendDocument.mockResolvedValue({
        message_id: 400,
        document: { file_id: 'file-abc' },
      });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      const result = await sendFile(
        'session-123',
        Buffer.from('content'),
        'report.pdf',
        'application/pdf',
        'document'
      );

      expect(bot.api.sendDocument).toHaveBeenCalledWith(PROJECT_GROUP_ID, expect.anything(), {
        message_thread_id: 100,
        caption: '[WEB] 📎 report.pdf',
      });
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          topicMessageId: 400,
          channel: 'WEB',
          direction: 'USER_TO_SUPPORT',
          text: '📎 report.pdf',
        })
      );
      expect(result).toEqual({
        messageId: 'msg-1',
        type: 'document',
        fileName: 'report.pdf',
        fileSize: 7,
        mimeType: 'application/pdf',
        timestamp: '2025-01-01T00:00:00.000Z',
      });
    });
  });

  describe('opening the ticket', () => {
    type OpenOptions = {
      card: unknown;
      findVisitor: () => Promise<unknown>;
      saveTopic: (topicId: number) => Promise<unknown>;
    };

    async function openWithFirstMessage(): Promise<OpenOptions> {
      userRepository.findByWebSessionId.mockResolvedValue({
        ...mockUser,
        topicId: null,
        sourceIp: '95.104.176.112',
      });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      return openSupportTicket.mock.calls[0]?.[1] as OpenOptions;
    }

    it('should put the page, the city and the ip of the visitor on the card', async () => {
      const options = await openWithFirstMessage();

      expect(options.card).toEqual({
        sourceUrl: 'https://example.com',
        sourceCity: 'Moscow',
        sourceIp: '95.104.176.112',
      });
    });

    it('should save the topic number on the web visitor', async () => {
      const options = await openWithFirstMessage();
      userRepository.updateTopicId.mockResolvedValue({ ...mockUser, topicId: 200 });

      await options.saveTopic(200);

      expect(userRepository.updateTopicId).toHaveBeenCalledWith('user-1', 200);
    });

    it('should re-read the web visitor by id under the lock', async () => {
      const options = await openWithFirstMessage();
      userRepository.findById.mockClear();

      await options.findVisitor();

      expect(userRepository.findById).toHaveBeenCalledWith('user-1');
    });

    it('should not greet the visitor twice when a parallel request opened the ticket', async () => {
      openSupportTicket.mockResolvedValue({
        visitor: { ...mockUser, topicId: 300 },
        topicId: 300,
        created: false,
      });

      await openWithFirstMessage();

      expect(messageRepository.createWebMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ text: messages.webOnboarding.ticketCreated })
      );
      expect(bot.api.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[WEB] Hello', {
        message_thread_id: 300,
      });
    });

    it('should open the ticket at the support desk of the project of the visitor', async () => {
      const desk2 = { ...desk, projectId: 2, groupId: -1002222222222 };
      getSupportDesk.mockReturnValue(desk2);
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, projectId: 2, topicId: null });
      bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
      messageRepository.createWebMessage.mockResolvedValue(mockMessage);

      await sendMessage('session-123', 'Hello');

      expect(getSupportDesk).toHaveBeenCalledWith(2);
      expect(openSupportTicket).toHaveBeenCalledWith(desk2, expect.anything());
      expect(bot.api.sendMessage).toHaveBeenCalledWith(-1002222222222, '[WEB] Hello', {
        message_thread_id: 200,
      });
    });

    it('should refuse the message when the project of the visitor has no support desk', async () => {
      const { logger } = await import('../../utils/logger.js');
      getSupportDesk.mockReturnValue(null);
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow(
        'Support desk unavailable'
      );
      expect(openSupportTicket).not.toHaveBeenCalled();
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 1, userId: 'user-1' }),
        expect.any(String)
      );
    });

    it.each(['reading the text', 'saving the greeting'])(
      'should deliver the message when the greeting fails: %s',
      async (stage) => {
        const failure = new Error('Не удалось подготовить приветствие');
        const { logger } = await import('../../utils/logger.js');
        const { captureError } = await import('../../config/sentry.js');
        userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
        bot.api.sendMessage.mockResolvedValue({ message_id: 300 });
        messageRepository.createWebMessage.mockResolvedValue(mockMessage);
        if (stage === 'reading the text') {
          findProject.mockRejectedValueOnce(failure);
        } else {
          messageRepository.createWebMessage.mockRejectedValueOnce(failure);
        }

        await expect(sendMessage('session-123', 'Вопрос')).resolves.toEqual(
          expect.objectContaining({ id: 'msg-1' })
        );

        expect(bot.api.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, '[WEB] Вопрос', {
          message_thread_id: 200,
        });
        expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: 'user-1',
            topicMessageId: 300,
            direction: 'USER_TO_SUPPORT',
            text: 'Вопрос',
            deliveryStatus: 'DELIVERED',
            deliveryError: null,
          })
        );
        expect(messageRepository.createWebMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ deliveryStatus: 'FAILED' })
        );
        expect(logger.error).toHaveBeenCalledWith(
          { err: failure, userId: 'user-1', topicId: 200 },
          'Web onboarding messages failed'
        );
        expect(captureError).toHaveBeenCalledWith(failure, {
          action: 'sendWebOnboardingMessages',
          userId: 'user-1',
          topicId: 200,
        });
      }
    );

    it('should not send the message when the ticket cannot be opened', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      openSupportTicket.mockRejectedValue(new Error('Telegram down'));

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow('Telegram down');
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('should record the message as undelivered when the project of the visitor has no support desk', async () => {
      getSupportDesk.mockReturnValue(null);
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow('Support desk unavailable');

      expect(messageRepository.createWebMessage).toHaveBeenCalledTimes(1);
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: undefined,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Hello',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: no_support_desk',
      });
    });

    it('should record the message as undelivered when the ticket cannot be opened', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      openSupportTicket.mockRejectedValue(new Error('Telegram down'));

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow('Telegram down');

      expect(messageRepository.createWebMessage).toHaveBeenCalledTimes(1);
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: undefined,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Hello',
        mediaFileId: undefined,
        mediaType: undefined,
        mediaDuration: undefined,
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Telegram down',
      });
    });

    it('should record a file as undelivered when the ticket cannot be opened', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      openSupportTicket.mockRejectedValue(new Error('Telegram down'));

      await expect(
        sendFile('session-123', Buffer.from('content'), 'report.pdf', 'application/pdf', 'document')
      ).rejects.toThrow('Telegram down');

      expect(bot.api.sendDocument).not.toHaveBeenCalled();
      expect(messageRepository.createWebMessage).toHaveBeenCalledTimes(1);
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith({
        userId: 'user-1',
        topicMessageId: undefined,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: '📎 report.pdf',
        mediaFileId: undefined,
        mediaType: 'DOCUMENT',
        mediaDuration: undefined,
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Telegram down',
      });
    });

    it('should record a file as undelivered when the project of the visitor has no support desk', async () => {
      getSupportDesk.mockReturnValue(null);
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });

      await expect(
        sendFile('session-123', Buffer.from('content'), 'report.pdf', 'application/pdf', 'document')
      ).rejects.toThrow('Support desk unavailable');

      expect(bot.api.sendDocument).not.toHaveBeenCalled();
      expect(messageRepository.createWebMessage).toHaveBeenCalledTimes(1);
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '📎 report.pdf',
          mediaFileId: undefined,
          mediaType: 'DOCUMENT',
          deliveryStatus: 'FAILED',
          deliveryError: 'TOPIC: no_support_desk',
        })
      );
    });

    it('should keep the original error for the visitor when the undelivered message cannot be recorded', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: null });
      openSupportTicket.mockRejectedValue(new Error('Telegram down'));
      messageRepository.createWebMessage.mockRejectedValue(new Error('Database is down'));

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow('Telegram down');
    });

    it('should record the message once when the topic exists and showing it fails', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, topicId: 100 });
      bot.api.sendMessage.mockRejectedValue(new Error('Telegram down'));

      await expect(sendMessage('session-123', 'Hello')).rejects.toThrow('Telegram down');

      expect(openSupportTicket).not.toHaveBeenCalled();
      expect(messageRepository.createWebMessage).toHaveBeenCalledTimes(1);
      expect(messageRepository.createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryStatus: 'FAILED', deliveryError: 'TOPIC: Telegram down' })
      );
    });
  });

  describe('linkTelegram', () => {
    it('should generate telegram link', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      const mockToken = {
        id: 'token-1',
        token: 'abc123',
        expiresAt: new Date('2025-01-01T01:00:00Z'),
      };
      webLinkTokenRepository.create.mockResolvedValue(mockToken);

      const result = await linkTelegram('session-123');

      expect(result.token).toBe('abc123');
      expect(result.telegramUrl).toBe('https://t.me/project_1_bot?start=abc123');
      expect(result.expiresAt).toBe('2025-01-01T01:00:00.000Z');
    });

    it('should lead to the bot of the visitor project', async () => {
      userRepository.findByWebSessionId.mockResolvedValue({ ...mockUser, projectId: 2 });
      webLinkTokenRepository.create.mockResolvedValue({
        id: 'token-1',
        token: 'abc123',
        expiresAt: new Date('2025-01-01T01:00:00Z'),
      });

      const result = await linkTelegram('session-123');

      expect(getProjectBot).toHaveBeenCalledWith(2);
      expect(result.telegramUrl).toBe('https://t.me/project_2_bot?start=abc123');
    });

    it('should create no link when the project bot is not running', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(mockUser);
      getProjectBot.mockReturnValue(null);

      await expect(linkTelegram('session-123')).rejects.toThrow('Project bot is not running');
      expect(webLinkTokenRepository.create).not.toHaveBeenCalled();
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(linkTelegram('invalid-session')).rejects.toThrow('Session not found');
    });
  });

  describe('closeTicket', () => {
    it('should close ticket with resolved status', async () => {
      const userWithTopic = { ...mockUser, topicId: 100, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      autoChangeStatus.mockResolvedValue({
        changed: true,
        oldStatus: 'IN_PROGRESS',
        newStatus: 'CLOSED',
      });
      bot.api.sendMessage.mockResolvedValue({});

      const result = await closeTicket('session-123', true, 'Great support!');

      expect(autoChangeStatus).toHaveBeenCalledWith(desk, userWithTopic, 'CLIENT_RESOLVED');
      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        '[WEB] ✅ Клиент закрыл тикет: "Great support!"',
        { message_thread_id: 100 }
      );
      expect(result.status).toBe('CLOSED');
    });

    it('should throw error when status change failed', async () => {
      const userWithTopic = { ...mockUser, topicId: 100, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      autoChangeStatus.mockResolvedValue({
        changed: false,
        oldStatus: 'IN_PROGRESS',
        newStatus: 'IN_PROGRESS',
      });

      await expect(closeTicket('session-123', true)).rejects.toThrow(
        'Failed to close ticket'
      );
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });

    it('should close ticket with unresolved status', async () => {
      const userWithTopic = { ...mockUser, topicId: 100, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      bot.api.sendMessage.mockResolvedValue({});

      await closeTicket('session-123', false);

      expect(bot.api.sendMessage).toHaveBeenCalledWith(
        PROJECT_GROUP_ID,
        '[WEB] ❌ Клиент закрыл тикет без решения',
        { message_thread_id: 100 }
      );
    });

    it('should throw error when session not found', async () => {
      userRepository.findByWebSessionId.mockResolvedValue(null);

      await expect(closeTicket('invalid-session', true)).rejects.toThrow('Session not found');
    });

    it('should still close the ticket when the project of the visitor has no support desk', async () => {
      const { logger } = await import('../../utils/logger.js');
      getSupportDesk.mockReturnValue(null);
      const userWithTopic = { ...mockUser, topicId: 100, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(userWithTopic);
      autoChangeStatus.mockResolvedValue({
        changed: true,
        oldStatus: 'IN_PROGRESS',
        newStatus: 'CLOSED',
      });

      const result = await closeTicket('session-123', true);

      expect(autoChangeStatus).toHaveBeenCalledWith(null, userWithTopic, 'CLIENT_RESOLVED');
      expect(bot.api.sendMessage).not.toHaveBeenCalled();
      expect(result.status).toBe('CLOSED');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: userWithTopic.projectId, userId: userWithTopic.id }),
        'Project support desk unavailable, web close note not sent'
      );
    });

    it('should throw error when ticket already closed', async () => {
      const closedUser = { ...mockUser, status: 'CLOSED' };
      userRepository.findByWebSessionId.mockResolvedValue(closedUser);

      await expect(closeTicket('session-123', true)).rejects.toThrow('Ticket already closed');
    });

    it('should not send message when no topic exists', async () => {
      const userWithoutTopic = { ...mockUser, topicId: null, status: 'IN_PROGRESS' };
      userRepository.findByWebSessionId.mockResolvedValue(userWithoutTopic);

      await closeTicket('session-123', true);

      expect(bot.api.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('processLinkToken', () => {
    const account = { tgUserId: BigInt(123456), tgUsername: 'johndoe', tgFirstName: 'John' };

    it('should refuse to link when another request has consumed the token', async () => {
      const { logger } = await import('../../utils/logger.js');
      webLinkTokenRepository.findValidByToken.mockResolvedValue({
        id: 'token-1',
        token: 'abc123',
        userId: 'user-1',
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
        createdAt: new Date(),
      });
      userRepository.findById.mockResolvedValue(mockUser);
      webLinkTokenRepository.consume.mockResolvedValue(false);
      userRepository.linkTelegramAccount.mockResolvedValue({ ...mockUser, ...account });

      const result = await processLinkToken('abc123', 1, account);

      expect(result).toBeNull();
      expect(webLinkTokenRepository.consume).toHaveBeenCalledWith('token-1');
      expect(userRepository.linkTelegramAccount).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { linkTokenId: 'token-1', userId: 'user-1' },
        'Ссылка привязки Telegram уже использована или просрочена'
      );
    });

    it('should link telegram account when token valid', async () => {
      const mockToken = { id: 'token-1', token: 'abc123', userId: 'user-1' };
      const linkedUser = { ...mockUser, tgUserId: BigInt(123456) };
      webLinkTokenRepository.findValidByToken.mockResolvedValue(mockToken);
      webLinkTokenRepository.consume.mockResolvedValue(true);
      userRepository.findById.mockResolvedValue(mockUser);
      userRepository.linkTelegramAccount.mockResolvedValue(linkedUser);

      const result = await processLinkToken('abc123', 1, account);

      expect(webLinkTokenRepository.consume).toHaveBeenCalledWith('token-1');
      expect(userRepository.linkTelegramAccount).toHaveBeenCalledWith(
        'user-1',
        BigInt(123456),
        'johndoe',
        'John'
      );
      expect(result).toEqual(linkedUser);
    });

    it('should return null when token not found', async () => {
      webLinkTokenRepository.findValidByToken.mockResolvedValue(null);

      const result = await processLinkToken('invalid', 1, { ...account, tgUsername: null });

      expect(result).toBeNull();
      expect(webLinkTokenRepository.consume).not.toHaveBeenCalled();
    });

    it('should refuse the link of project A opened in the bot of project B and keep it', async () => {
      const { logger } = await import('../../utils/logger.js');
      webLinkTokenRepository.findValidByToken.mockResolvedValue({
        id: 'token-1',
        token: 'abc123',
        userId: 'user-1',
      });
      userRepository.findById.mockResolvedValue({ ...mockUser, projectId: 1 });

      const result = await processLinkToken('abc123', 2, account);

      expect(result).toBeNull();
      expect(webLinkTokenRepository.consume).not.toHaveBeenCalled();
      expect(userRepository.linkTelegramAccount).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        { botProjectId: 2, visitorProjectId: 1, userId: 'user-1' },
        'Link token opened in a bot of another project'
      );
    });

    it('should return null when the visitor of the link is gone', async () => {
      webLinkTokenRepository.findValidByToken.mockResolvedValue({
        id: 'token-1',
        token: 'abc123',
        userId: 'user-1',
      });
      userRepository.findById.mockResolvedValue(null);

      expect(await processLinkToken('abc123', 1, account)).toBeNull();
      expect(webLinkTokenRepository.consume).not.toHaveBeenCalled();
    });
  });
});
