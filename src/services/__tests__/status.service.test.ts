import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { User } from '../../generated/prisma/client.js';
import { autoChangeStatus, reopenTicket } from '../status.service.js';
import { visitorChannels } from '../../channels/index.js';
import { messages } from '../../config/messages.js';
import type { SupportDesk } from '../support-desk.js';

/** Группа поддержки проекта посетителя — со стола поддержки, не из окружения */
const PROJECT_GROUP_ID = -1009876543210;
const TOPIC_ID = 342;

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: {
    updateStatus: vi.fn(),
  },
}));

vi.mock('../../db/repositories/event.repository.js', () => ({
  eventRepository: {
    create: vi.fn(),
  },
}));

vi.mock('../topic.service.js', () => ({
  updateTicketCard: vi.fn(),
}));

vi.mock('../sla.service.js', () => ({
  startSlaTimers: vi.fn(),
  cancelAllSlaTimers: vi.fn(),
}));

vi.mock('../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

vi.mock('../../bot/bot.js', () => ({
  bot: { api: { sendMessage: vi.fn() } },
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

function buildUser(overrides: Partial<User>): User {
  return {
    id: 'user-1',
    status: 'CLOSED',
    topicId: TOPIC_ID,
    webSessionId: null,
    cardMessageId: null,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    phone: null,
    sourceUrl: null,
    createdAt: new Date('2026-07-29T10:00:00Z'),
    ...overrides,
  } as User;
}

describe('status.service', () => {
  let updateStatus: Mock;
  let createEvent: Mock;
  let startSlaTimers: Mock;
  let cancelAllSlaTimers: Mock;
  let api: { sendMessage: Mock };
  let desk: SupportDesk;

  beforeEach(async () => {
    vi.clearAllMocks();

    const userRepo = await import('../../db/repositories/user.repository.js');
    updateStatus = userRepo.userRepository.updateStatus as Mock;

    const eventRepo = await import('../../db/repositories/event.repository.js');
    createEvent = eventRepo.eventRepository.create as Mock;

    const slaService = await import('../sla.service.js');
    startSlaTimers = slaService.startSlaTimers as Mock;
    cancelAllSlaTimers = slaService.cancelAllSlaTimers as Mock;

    // clearAllMocks сбрасывает вызовы, но не заглушенное поведение,
    // поэтому удачный путь задаётся заново перед каждой проверкой
    updateStatus.mockResolvedValue(undefined);
    createEvent.mockResolvedValue(undefined);

    api = { sendMessage: vi.fn() };
    desk = { api: api as never, projectId: 1, groupId: PROJECT_GROUP_ID };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('autoChangeStatus', () => {
    let sendToUser: Mock;
    let botSendMessage: Mock;
    let captureError: Mock;

    beforeEach(async () => {
      sendToUser = (await import('../../http/ws/connection-manager.js')).sendToUser as Mock;
      sendToUser.mockReturnValue(true);
      botSendMessage = (await import('../../bot/bot.js')).bot.api.sendMessage as Mock;
      captureError = (await import('../../config/sentry.js')).captureError as Mock;
    });

    it('should tell the visitor channels about the new status through the channel module', async () => {
      const notify = vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockResolvedValue();
      const user = buildUser({ status: 'NEW', webSessionId: 'session-1' });

      const result = await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(result).toEqual({ changed: true, oldStatus: 'NEW', newStatus: 'IN_PROGRESS' });
      expect(notify).toHaveBeenCalledWith(user, 'IN_PROGRESS');
    });

    it('should send the status event to the widget of a web visitor', async () => {
      const user = buildUser({ status: 'NEW', webSessionId: 'session-1' });

      await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'status', { status: 'IN_PROGRESS' });
    });

    it('should send nothing to the personal chat of a Telegram visitor', async () => {
      const user = buildUser({ status: 'NEW', tgUserId: 777n });

      await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(sendToUser).not.toHaveBeenCalled();
      expect(botSendMessage).not.toHaveBeenCalled();
    });

    it('should not notify anyone when the status does not change', async () => {
      const notify = vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockResolvedValue();
      const user = buildUser({ status: 'IN_PROGRESS', webSessionId: 'session-1' });

      const result = await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(result.changed).toBe(false);
      expect(notify).not.toHaveBeenCalled();
    });

    it('should keep the status change when the notification fails', async () => {
      const failure = new Error('Socket closed');
      vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockRejectedValue(failure);
      const user = buildUser({ status: 'NEW', webSessionId: 'session-1' });

      const result = await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(result).toEqual({ changed: true, oldStatus: 'NEW', newStatus: 'IN_PROGRESS' });
      expect(updateStatus).toHaveBeenCalledWith('user-1', 'IN_PROGRESS');
      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ userId: 'user-1', channel: 'WEB' })
      );
    });

    it('should update the ticket card of a web visitor', async () => {
      const updateTicketCard = (await import('../topic.service.js')).updateTicketCard as Mock;
      const user = buildUser({ status: 'NEW', webSessionId: 'session-1', cardMessageId: 700 });

      await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(updateTicketCard).toHaveBeenCalledWith(desk, 700, user, 'IN_PROGRESS');
    });

    it('should update the ticket card of a Telegram visitor', async () => {
      const updateTicketCard = (await import('../topic.service.js')).updateTicketCard as Mock;
      const user = buildUser({
        status: 'NEW',
        tgUserId: 777n,
        tgFirstName: 'Иван',
        cardMessageId: 700,
      });

      await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(updateTicketCard).toHaveBeenCalledWith(desk, 700, user, 'IN_PROGRESS');
    });

    it('should change the status but leave the card when the project has no support desk', async () => {
      const updateTicketCard = (await import('../topic.service.js')).updateTicketCard as Mock;
      const { logger } = await import('../../utils/logger.js');
      const user = buildUser({ status: 'IN_PROGRESS', tgUserId: 777n, cardMessageId: 700 });

      const result = await autoChangeStatus(null, user, 'CLIENT_RESOLVED');

      expect(result).toEqual({ changed: true, oldStatus: 'IN_PROGRESS', newStatus: 'CLOSED' });
      expect(updateStatus).toHaveBeenCalledWith('user-1', 'CLOSED');
      expect(updateTicketCard).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1' }),
        'Project has no support group, ticket card not updated'
      );
    });

    it('should not touch the card when the visitor has none', async () => {
      const updateTicketCard = (await import('../topic.service.js')).updateTicketCard as Mock;
      const user = buildUser({ status: 'NEW', webSessionId: 'session-1' });

      await autoChangeStatus(desk, user, 'SUPPORT_REPLY');

      expect(updateTicketCard).not.toHaveBeenCalled();
    });
  });

  describe('reopenTicket', () => {
    it('should move a closed ticket back to NEW', async () => {
      const user = buildUser({ status: 'CLOSED' });

      const reopened = await reopenTicket(desk, user, TOPIC_ID);

      expect(reopened).toBe(true);
      expect(updateStatus).toHaveBeenCalledWith('user-1', 'NEW');
      expect(createEvent).toHaveBeenCalledWith({
        userId: 'user-1',
        eventType: 'REOPENED',
        oldValue: 'CLOSED',
        newValue: 'NEW',
      });
    });

    it('should notify the support topic about the reopen', async () => {
      const user = buildUser({ status: 'CLOSED' });

      await reopenTicket(desk, user, TOPIC_ID);

      expect(api.sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, messages.reopened, {
        message_thread_id: TOPIC_ID,
      });
    });

    it('should restart SLA timers from scratch', async () => {
      const user = buildUser({ status: 'CLOSED' });

      await reopenTicket(desk, user, TOPIC_ID);

      expect(cancelAllSlaTimers).toHaveBeenCalledWith('user-1', TOPIC_ID);
      expect(startSlaTimers).toHaveBeenCalledWith('user-1', TOPIC_ID);

      const cancelOrder = cancelAllSlaTimers.mock.invocationCallOrder[0] ?? 0;
      const startOrder = startSlaTimers.mock.invocationCallOrder[0] ?? 0;
      expect(cancelOrder).toBeLessThan(startOrder);
    });

    it('should do nothing when the ticket is not closed', async () => {
      const user = buildUser({ status: 'IN_PROGRESS' });

      const reopened = await reopenTicket(desk, user, TOPIC_ID);

      expect(reopened).toBe(false);
      expect(updateStatus).not.toHaveBeenCalled();
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(startSlaTimers).not.toHaveBeenCalled();
    });

    it('should do nothing when the status change failed', async () => {
      updateStatus.mockRejectedValue(new Error('Database unavailable'));
      const user = buildUser({ status: 'CLOSED' });

      const reopened = await reopenTicket(desk, user, TOPIC_ID);

      expect(reopened).toBe(false);
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(cancelAllSlaTimers).not.toHaveBeenCalled();
      expect(startSlaTimers).not.toHaveBeenCalled();
    });

    it('should let a failed topic notification reach the caller', async () => {
      api.sendMessage.mockRejectedValue(new Error('Topic deleted'));
      const user = buildUser({ status: 'CLOSED' });

      await expect(reopenTicket(desk, user, TOPIC_ID)).rejects.toThrow('Topic deleted');
    });
  });
});
