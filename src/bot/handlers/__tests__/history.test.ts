import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext } from '../../context.js';
import { historyHandler } from '../history.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../services/ticket.service.js', () => ({
  findUserByTopicId: vi.fn(),
}));

vi.mock('../../../db/repositories/event.repository.js', () => ({
  eventRepository: { findByUserId: vi.fn() },
}));

vi.mock('../../../services/project-settings.service.js', () => ({
  getProjectSettings: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1001234567890 };

describe('history', () => {
  let findUserByTopicId: Mock;
  let ctx: { project: typeof PROJECT; message: { message_thread_id: number }; reply: Mock };

  beforeEach(async () => {
    vi.clearAllMocks();
    findUserByTopicId = (await import('../../../services/ticket.service.js'))
      .findUserByTopicId as Mock;
    const { eventRepository } = await import('../../../db/repositories/event.repository.js');
    (eventRepository.findByUserId as Mock).mockResolvedValue([]);
    const settings = await import('../../../services/project-settings.service.js');
    (settings.getProjectSettings as Mock).mockResolvedValue({ timezone: 'Europe/Moscow' });

    ctx = {
      project: PROJECT,
      message: { message_thread_id: 100 },
      reply: vi.fn().mockResolvedValue({}),
    };
  });

  describe('historyHandler', () => {
    it.each([
      ['first', 'напоминание'],
      ['second', 'напоминание'],
      ['reminder', 'напоминание'],
      ['escalation', 'эскалация'],
    ])('should show the %s SLA reminder in Russian', async (level, label) => {
      findUserByTopicId.mockResolvedValue({ id: 'user-1', projectId: PROJECT.projectId });
      const { eventRepository } = await import('../../../db/repositories/event.repository.js');
      vi.mocked(eventRepository.findByUserId).mockResolvedValue([{
        id: 'event-1', userId: 'user-1', eventType: 'SLA_REMINDER',
        createdAt: new Date('2026-12-01T10:00:00Z'), oldValue: null, newValue: level,
        question: null, sourceUrl: null,
      }]);

      await historyHandler(ctx as unknown as BotContext);

      expect(ctx.reply).toHaveBeenCalledWith(
        expect.stringContaining(`⏰ Напоминание: ${label}`),
        { message_thread_id: 100 }
      );
    });

    it('should look the visitor of the topic up in the bot project', async () => {
      findUserByTopicId.mockResolvedValue({ id: 'user-1', projectId: PROJECT.projectId });

      await historyHandler(ctx as unknown as BotContext);

      expect(findUserByTopicId).toHaveBeenCalledWith(PROJECT.projectId, 100);
      expect(ctx.reply).toHaveBeenCalledWith(messages.history.empty, { message_thread_id: 100 });
    });

    it('should report an unknown topic', async () => {
      findUserByTopicId.mockResolvedValue(null);

      await historyHandler(ctx as unknown as BotContext);

      expect(ctx.reply).toHaveBeenCalledWith(messages.history.userNotFound, {
        message_thread_id: 100,
      });
    });
  });
});
