import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { BotContext } from '../../context.js';
import type { User } from '../../../generated/prisma/client.js';
import { callbackHandler } from '../callback.js';
import { visitorChannels } from '../../../channels/index.js';
import { messages, formatMessage } from '../../../config/messages.js';
import { STATUS_LABELS } from '../../../constants/status.js';

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(), updateStatus: vi.fn() },
}));

vi.mock('../../../db/repositories/event.repository.js', () => ({
  eventRepository: { create: vi.fn() },
}));

vi.mock('../../../services/topic.service.js', () => ({
  updateTicketCard: vi.fn(),
}));

vi.mock('../../../services/autoclose.service.js', () => ({
  startAutocloseTimer: vi.fn(),
  cancelAutocloseTimer: vi.fn(),
}));

vi.mock('../../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

vi.mock('../../bot.js', () => ({
  bot: { api: { sendMessage: vi.fn() } },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 1, connectionId: 'connection-1', groupId: -1007000000007 };

function buildVisitor(overrides: Partial<User>): User {
  return {
    id: 'user-1',
    projectId: PROJECT.projectId,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: null,
    topicId: 342,
    cardMessageId: null,
    status: 'NEW',
    phone: null,
    sourceUrl: null,
    sourceCity: null,
    sourceIp: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

describe('callback', () => {
  let findById: Mock;
  let sendToUser: Mock;
  let captureError: Mock;
  let answerCallbackQuery: Mock;
  let sendMessage: Mock;
  let ctx: BotContext;

  beforeEach(async () => {
    vi.clearAllMocks();

    const userRepo = await import('../../../db/repositories/user.repository.js');
    findById = userRepo.userRepository.findById as Mock;
    (userRepo.userRepository.updateStatus as Mock).mockResolvedValue(undefined);
    const eventRepo = await import('../../../db/repositories/event.repository.js');
    (eventRepo.eventRepository.create as Mock).mockResolvedValue(undefined);
    sendToUser = (await import('../../../http/ws/connection-manager.js')).sendToUser as Mock;
    sendToUser.mockReturnValue(true);
    captureError = (await import('../../../config/sentry.js')).captureError as Mock;

    answerCallbackQuery = vi.fn().mockResolvedValue(undefined);
    sendMessage = vi.fn().mockResolvedValue(undefined);
    ctx = {
      project: PROJECT,
      callbackQuery: { data: 'status:IN_PROGRESS:user-1' },
      chat: { id: -1001234567890 },
      answerCallbackQuery,
      api: { sendMessage },
    } as unknown as BotContext;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('callbackHandler', () => {
    it('should not change the status of a visitor of another project', async () => {
      const { userRepository } = await import('../../../db/repositories/user.repository.js');
      findById.mockResolvedValue(buildVisitor({ projectId: PROJECT.projectId + 1 }));

      await callbackHandler(ctx);

      expect(answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.userNotFound });
      expect(userRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('should tell the visitor channels about the new status through the channel module', async () => {
      const user = buildVisitor({ webSessionId: 'session-1' });
      findById.mockResolvedValue(user);
      const notify = vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockResolvedValue();

      await callbackHandler(ctx);

      expect(notify).toHaveBeenCalledWith(user, 'IN_PROGRESS');
    });

    it('should send the status event to the widget of a web visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1' }));

      await callbackHandler(ctx);

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'status', { status: 'IN_PROGRESS' });
    });

    it('should send nothing to the widget of a Telegram-only visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ tgUserId: 777n }));

      await callbackHandler(ctx);

      expect(sendToUser).not.toHaveBeenCalled();
    });

    it('should update the ticket card of a web visitor', async () => {
      const updateTicketCard = (await import('../../../services/topic.service.js'))
        .updateTicketCard as Mock;
      const user = buildVisitor({ webSessionId: 'session-1', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await callbackHandler(ctx);

      expect(updateTicketCard).toHaveBeenCalledWith({ api: ctx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId }, 700, user, 'IN_PROGRESS');
    });

    it('should update the ticket card of a Telegram visitor', async () => {
      const updateTicketCard = (await import('../../../services/topic.service.js'))
        .updateTicketCard as Mock;
      const user = buildVisitor({ tgUserId: 777n, tgFirstName: 'Иван', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await callbackHandler(ctx);

      expect(updateTicketCard).toHaveBeenCalledWith({ api: ctx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId }, 700, user, 'IN_PROGRESS');
    });

    it('should finish the status change when the notification fails', async () => {
      const failure = new Error('Socket closed');
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1', topicId: 342 }));
      vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockRejectedValue(failure);

      await callbackHandler(ctx);

      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ userId: 'user-1', channel: 'WEB' })
      );
      expect(answerCallbackQuery).toHaveBeenCalledWith({
        text: formatMessage(messages.callbacks.statusChanged, {
          status: STATUS_LABELS.IN_PROGRESS,
        }),
      });
      expect(sendMessage).toHaveBeenCalledWith(
        -1001234567890,
        formatMessage(messages.status.changed, {
          oldStatus: STATUS_LABELS.NEW,
          newStatus: STATUS_LABELS.IN_PROGRESS,
        }),
        { message_thread_id: 342 }
      );
    });
  });
});
