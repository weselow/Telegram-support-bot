import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { MessageMap, User } from '../../generated/prisma/client.js';
import { resendMessage } from '../resend.service.js';

vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn(), recordTelegramFailure: vi.fn() }));

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    findById: vi.fn(),
    claimForResend: vi.fn(),
    recordDelivery: vi.fn(),
  },
}));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../bot/bot-registry.js', () => ({
  getSupportDesk: vi.fn(),
}));

vi.mock('../message.service.js', () => ({
  showToSupport: vi.fn(),
}));

vi.mock('../topic.service.js', () => ({ openTopicForVisitor: vi.fn() }));

vi.mock('../reply.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../reply.service.js')>()),
  deliverRecordedReply: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const desk = { api: {} as never, projectId: 7, groupId: -1007000000007 };

describe('resend.service', () => {
  let findById: Mock;
  let claimForResend: Mock;
  let recordDelivery: Mock;
  let findVisitor: Mock;
  let getSupportDesk: Mock;
  let showToSupport: Mock;
  let deliverRecordedReply: Mock;

  const visitor = {
    id: 'user-1',
    projectId: 7,
    topicId: 342,
    tgUserId: BigInt(999),
    webSessionId: null,
  } as User;

  const failedReply = {
    id: 'map-1',
    userId: 'user-1',
    direction: 'SUPPORT_TO_USER',
    channel: 'TELEGRAM',
    text: 'Ответ сотрудника',
    mediaFileId: null,
    mediaType: null,
    mediaDuration: null,
    isInternal: false,
    deliveryStatus: 'FAILED',
    deliveryError: 'TELEGRAM: bot_not_running',
  } as MessageMap;

  const failedVisitorMessage = {
    ...failedReply,
    id: 'map-2',
    direction: 'USER_TO_SUPPORT',
    channel: 'WEB',
    text: 'Вопрос посетителя',
    deliveryError: 'Forbidden: bot was kicked',
  } as MessageMap;

  beforeEach(async () => {
    vi.clearAllMocks();

    const messages = await import('../../db/repositories/message.repository.js');
    findById = messages.messageRepository.findById as Mock;
    claimForResend = messages.messageRepository.claimForResend as Mock;
    recordDelivery = messages.messageRepository.recordDelivery as Mock;
    findVisitor = (await import('../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    getSupportDesk = (await import('../../bot/bot-registry.js')).getSupportDesk as Mock;
    showToSupport = (await import('../message.service.js')).showToSupport as Mock;
    deliverRecordedReply = (await import('../reply.service.js')).deliverRecordedReply as Mock;

    findVisitor.mockResolvedValue(visitor);
    claimForResend.mockResolvedValue(true);
    getSupportDesk.mockReturnValue(desk);
    recordDelivery.mockImplementation((id: string, outcome: object) =>
      Promise.resolve({ ...failedVisitorMessage, id, ...outcome })
    );
  });

  describe('resendMessage', () => {
    it('should send an undelivered reply to the visitor again by the same record', async () => {
      findById.mockResolvedValue(failedReply);
      const stored = { ...failedReply, deliveryStatus: 'DELIVERED', deliveryError: null };
      deliverRecordedReply.mockResolvedValue({
        stored,
        outcomes: [{ channel: 'TELEGRAM', status: 'delivered' }],
      });

      const result = await resendMessage(7, 'map-1');

      expect(claimForResend).toHaveBeenCalledWith('map-1');
      expect(deliverRecordedReply).toHaveBeenCalledWith(
        visitor,
        { text: 'Ответ сотрудника' },
        failedReply
      );
      expect(result).toEqual({ status: 'delivered', record: stored });
    });

    it('should report a reply that failed again with the record marked undelivered', async () => {
      findById.mockResolvedValue(failedReply);
      deliverRecordedReply.mockResolvedValue({
        stored: failedReply,
        outcomes: [{ channel: 'TELEGRAM', status: 'failed', error: 'bot_not_running' }],
      });

      const result = await resendMessage(7, 'map-1');

      expect(result).toEqual({ status: 'failed', record: failedReply });
    });

    it('should mark a reply undelivered when the visitor has no channel left', async () => {
      findById.mockResolvedValue(failedReply);
      findVisitor.mockResolvedValue({ ...visitor, tgUserId: null, webSessionId: null });

      const result = await resendMessage(7, 'map-1');

      expect(deliverRecordedReply).not.toHaveBeenCalled();
      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'VISITOR: no_channel',
      });
      expect(result.status).toBe('failed');
    });

    it('should show an undelivered visitor message in the topic again and store its number', async () => {
      findById.mockResolvedValue(failedVisitorMessage);
      showToSupport.mockResolvedValue({ topicMessageId: 900 });

      const result = await resendMessage(7, 'map-2');

      expect(showToSupport).toHaveBeenCalledWith(desk, visitor, 342, {
        channel: 'WEB',
        text: 'Вопрос посетителя',
        attachment: undefined,
      });
      expect(recordDelivery).toHaveBeenCalledWith('map-2', {
        deliveryStatus: 'DELIVERED',
        deliveryError: null,
        topicMessageId: 900,
      });
      expect(result.status).toBe('delivered');
    });

    it('should send a visitor attachment again by its Telegram file', async () => {
      findById.mockResolvedValue({
        ...failedVisitorMessage,
        channel: 'TELEGRAM',
        text: '[Голосовое сообщение]',
        mediaFileId: 'voice-1',
        mediaType: 'VOICE',
        mediaDuration: 7,
      });
      showToSupport.mockResolvedValue({ topicMessageId: 901 });

      await resendMessage(7, 'map-2');

      expect(showToSupport).toHaveBeenCalledWith(desk, visitor, 342, {
        channel: 'TELEGRAM',
        text: '',
        attachment: { fileId: 'voice-1', mediaType: 'VOICE', duration: 7 },
      });
    });

    it('should record the new reason when Telegram refuses again', async () => {
      findById.mockResolvedValue(failedVisitorMessage);
      showToSupport.mockRejectedValue(new Error('Bad Request: message thread not found'));

      const result = await resendMessage(7, 'map-2');

      expect(recordDelivery).toHaveBeenCalledWith('map-2', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Bad Request: message thread not found',
      });
      expect(result.status).toBe('failed');
    });

    it('should mark a visitor message undelivered when the project bot is not running', async () => {
      findById.mockResolvedValue(failedVisitorMessage);
      getSupportDesk.mockReturnValue(null);

      await resendMessage(7, 'map-2');

      expect(showToSupport).not.toHaveBeenCalled();
      expect(recordDelivery).toHaveBeenCalledWith('map-2', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: no_support_desk',
      });
    });

    it.each(['TELEGRAM', 'WEB'] as const)('should open a new topic when resending a message of a visitor without a topic (%s)', async (channel) => {
      const { openTopicForVisitor } = await import('../topic.service.js');
      const withoutTopic = { ...visitor, topicId: null, tgUserId: channel === 'TELEGRAM' ? 999n : null, webSessionId: channel === 'WEB' ? 'session-123' : null };
      const opened = { ...withoutTopic, topicId: 500 };
      findById.mockResolvedValue({ ...failedVisitorMessage, channel });
      findVisitor.mockResolvedValue(withoutTopic);
      vi.mocked(openTopicForVisitor).mockResolvedValue({ visitor: opened, topicId: 500, created: true });
      showToSupport.mockResolvedValue({ topicMessageId: 901 });

      expect((await resendMessage(7, 'map-2')).status).toBe('delivered');

      expect(openTopicForVisitor).toHaveBeenCalledWith(desk, withoutTopic);
      expect(showToSupport).toHaveBeenCalledWith(desk, opened, 500, expect.objectContaining({ channel }));
    });

    it('should mark the message failed when the new topic cannot be opened', async () => {
      const { openTopicForVisitor } = await import('../topic.service.js');
      findById.mockResolvedValue(failedVisitorMessage);
      findVisitor.mockResolvedValue({ ...visitor, topicId: null });
      vi.mocked(openTopicForVisitor).mockRejectedValue(new Error('Cannot create topic'));

      expect((await resendMessage(7, 'map-2')).status).toBe('failed');

      expect(showToSupport).not.toHaveBeenCalled();
      expect(recordDelivery).toHaveBeenCalledWith('map-2', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TOPIC: Cannot create topic',
      });
    });

    it('should not send twice when another resend took the message first', async () => {
      findById.mockResolvedValue(failedReply);
      claimForResend.mockResolvedValue(false);

      const result = await resendMessage(7, 'map-1');

      expect(deliverRecordedReply).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'skipped', reason: 'not_failed' });
    });

    it('should skip a message that is not marked undelivered', async () => {
      findById.mockResolvedValue({ ...failedReply, deliveryStatus: 'DELIVERED' });

      const result = await resendMessage(7, 'map-1');

      expect(claimForResend).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'skipped', reason: 'not_failed' });
    });

    it('should skip a note for staff even if it is marked undelivered', async () => {
      findById.mockResolvedValue({ ...failedReply, isInternal: true });

      const result = await resendMessage(7, 'map-1');

      expect(result).toEqual({ status: 'skipped', reason: 'not_failed' });
    });

    it('should not find a message of another project', async () => {
      findById.mockResolvedValue(failedReply);
      findVisitor.mockResolvedValue({ ...visitor, projectId: 8 });

      const result = await resendMessage(7, 'map-1');

      expect(claimForResend).not.toHaveBeenCalled();
      expect(deliverRecordedReply).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'skipped', reason: 'not_found' });
    });

    it('should keep a reply undelivered when no channel had anything to show again', async () => {
      findById.mockResolvedValue(failedReply);
      deliverRecordedReply.mockResolvedValue({
        stored: { ...failedReply, deliveryStatus: 'PENDING', deliveryError: null },
        outcomes: [{ channel: 'TELEGRAM', status: 'notSent' }],
      });

      const result = await resendMessage(7, 'map-1');

      expect(recordDelivery).toHaveBeenCalledWith('map-1', {
        deliveryStatus: 'FAILED',
        deliveryError: 'TELEGRAM: nothing_to_show',
      });
      expect(result.status).toBe('failed');
    });

    it('should skip an unknown message', async () => {
      findById.mockResolvedValue(null);

      expect(await resendMessage(7, 'missing')).toEqual({ status: 'skipped', reason: 'not_found' });
    });

    it('should skip a message that cannot be rebuilt from history without claiming it', async () => {
      findById.mockResolvedValue({
        ...failedVisitorMessage,
        text: '📎 big.pdf',
        mediaType: 'DOCUMENT',
      });

      const result = await resendMessage(7, 'map-2');

      expect(claimForResend).not.toHaveBeenCalled();
      expect(result).toEqual({ status: 'skipped', reason: 'not_restorable' });
    });
  });
});
