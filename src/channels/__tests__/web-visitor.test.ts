import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { MessageMap, User } from '../../generated/prisma/client.js';
import type { SupportReply } from '../types.js';
import { webVisitor } from '../web-visitor.js';

vi.mock('../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const VISITOR: User = {
  id: 'user-1',
  projectId: 7,
  tgUserId: null,
  tgUsername: null,
  tgFirstName: null,
  webSessionId: 'session-1',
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

/** Адрес вложения, подписанный для проекта посетителя (№7) */
function signedPathOf(fileId: string): RegExp {
  return new RegExp(`^/api/media/${fileId}\\?p=7&e=\\d+&s=[\\w-]{43}$`);
}

function buildRecord(overrides: Partial<MessageMap>): MessageMap {
  return {
    id: 'msg-1',
    userId: 'user-1',
    dmMessageId: null,
    topicMessageId: 77,
    direction: 'SUPPORT_TO_USER',
    channel: 'TELEGRAM',
    text: 'Здравствуйте',
    mediaFileId: null,
    mediaType: null,
    mediaDuration: null,
    createdAt: new Date('2026-12-10T08:30:00Z'),
    ...overrides,
  };
}

describe('web-visitor', () => {
  let sendToUser: Mock;
  let warn: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();
    const connections = await import('../../http/ws/connection-manager.js');
    sendToUser = connections.sendToUser as Mock;
    sendToUser.mockReturnValue(true);
    const { logger } = await import('../../utils/logger.js');
    warn = logger.warn as Mock;
  });

  describe('deliverReply', () => {
    it('should send the reply text with id and time taken from the record', async () => {
      const reply: SupportReply = { text: 'Здравствуйте' };

      const result = await webVisitor.deliverReply(VISITOR, reply, buildRecord({}));

      expect(result).toEqual({ delivered: true });
      expect(sendToUser).toHaveBeenCalledWith('user-1', 'message', {
        id: 'msg-1',
        text: 'Здравствуйте',
        from: 'support',
        channel: 'telegram',
        timestamp: '2026-12-10T08:30:00.000Z',
      });
    });

    it('should mark the message with the channel stored in the record', async () => {
      await webVisitor.deliverReply(VISITOR, { text: 'Ответ' }, buildRecord({ channel: 'WEB' }));

      expect(sendToUser).toHaveBeenCalledWith(
        'user-1',
        'message',
        expect.objectContaining({ channel: 'web' })
      );
    });

    it('should take the text from the reply, not the placeholder stored in the record', async () => {
      const reply: SupportReply = { text: '', mediaFileId: 'photo-1', mediaType: 'IMAGE' };
      const record = buildRecord({
        text: '[Изображение]',
        mediaFileId: 'photo-1',
        mediaType: 'IMAGE',
      });

      await webVisitor.deliverReply(VISITOR, reply, record);

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'message', {
        id: 'msg-1',
        text: '',
        from: 'support',
        channel: 'telegram',
        timestamp: '2026-12-10T08:30:00.000Z',
        imageUrl: expect.stringMatching(signedPathOf('photo-1')) as unknown,
      });
    });

    it('should send a voice reply as a player link with its duration', async () => {
      const reply: SupportReply = {
        text: '',
        mediaFileId: 'voice-1',
        mediaType: 'VOICE',
        mediaDuration: 12,
      };

      await webVisitor.deliverReply(VISITOR, reply, buildRecord({}));

      expect(sendToUser).toHaveBeenCalledWith(
        'user-1',
        'message',
        expect.objectContaining({
          voiceUrl: expect.stringMatching(signedPathOf('voice-1')),
          voiceDuration: 12,
        })
      );
    });

    it('should send a document with a caption as a file link', async () => {
      const reply: SupportReply = {
        text: 'Договор',
        mediaFileId: 'doc-1',
        mediaType: 'DOCUMENT',
      };

      await webVisitor.deliverReply(VISITOR, reply, buildRecord({}));

      expect(sendToUser).toHaveBeenCalledWith(
        'user-1',
        'message',
        expect.objectContaining({
          text: 'Договор',
          fileUrl: expect.stringMatching(signedPathOf('doc-1')),
        })
      );
    });

    it('should send nothing when the reply has neither text nor attachment', async () => {
      const result = await webVisitor.deliverReply(VISITOR, { text: '' }, buildRecord({}));

      expect(result).toEqual({ delivered: false });
      expect(sendToUser).not.toHaveBeenCalled();
    });

    it('should name the answered message in the event sent to the widget', async () => {
      const reply: SupportReply = { text: 'Здравствуйте', replyTo: buildRecord({ id: 'msg-9' }) };

      const result = await webVisitor.deliverReply(VISITOR, reply, buildRecord({}));

      expect(result).toEqual({ delivered: true });
      expect(sendToUser).toHaveBeenCalledWith('user-1', 'message', {
        id: 'msg-1',
        text: 'Здравствуйте',
        from: 'support',
        channel: 'telegram',
        timestamp: '2026-12-10T08:30:00.000Z',
        replyTo: 'msg-9',
      });
    });

    it('should name the answered message even when it came from the widget', async () => {
      // Сообщение из виджета в личке не показывалось — номера в личке у записи нет
      const answered = buildRecord({ id: 'msg-9', channel: 'WEB' });
      const reply: SupportReply = { text: 'Здравствуйте', replyTo: answered };

      await webVisitor.deliverReply(VISITOR, reply, buildRecord({}));

      expect(sendToUser).toHaveBeenCalledWith(
        'user-1',
        'message',
        expect.objectContaining({ replyTo: 'msg-9' })
      );
    });

    it('should not fail when the visitor is offline', async () => {
      sendToUser.mockReturnValue(false);

      const result = await webVisitor.deliverReply(VISITOR, { text: 'Ответ' }, buildRecord({}));

      expect(result).toEqual({ delivered: true });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('notifyStatusChanged', () => {
    it('should send the new status to the widget', async () => {
      await webVisitor.notifyStatusChanged?.(VISITOR, 'CLOSED');

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'status', { status: 'CLOSED' });
      expect(warn).not.toHaveBeenCalled();
    });

    it('should warn when the visitor is offline', async () => {
      sendToUser.mockReturnValue(false);

      await webVisitor.notifyStatusChanged?.(VISITOR, 'IN_PROGRESS');

      expect(warn).toHaveBeenCalledWith(
        { userId: 'user-1', webSessionId: 'session-1' },
        'Failed to send status update to web client'
      );
    });
  });

  describe('notifyChannelLinked', () => {
    it('should tell the widget which Telegram account was linked', async () => {
      await webVisitor.notifyChannelLinked?.(VISITOR, '@ivan');

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'channel_linked', { telegram: '@ivan' });
    });
  });

  describe('optional events', () => {
    it('should leave reply editing and autoclose notice to other channels', () => {
      expect(webVisitor.editReply).toBeUndefined();
      expect(webVisitor.notifyAutoclosed).toBeUndefined();
    });
  });
});
