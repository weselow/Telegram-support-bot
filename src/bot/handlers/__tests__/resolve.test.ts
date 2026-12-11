import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import type { Project } from '../../../generated/prisma/client.js';
import { resolveCallbackHandler } from '../resolve.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../../services/status.service.js', () => ({
  autoChangeStatus: vi.fn(),
}));

// Тексты посетителю читает настоящий visitor-texts.service: подменена только база
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 1, connectionId: 'connection-1', groupId: -1009000000009 };

/** Проект бота без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT_ROW: Project = {
  id: 1,
  accountId: 3,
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

/** Свои тексты проекта: по ним видно, что каждый ответ на кнопку берёт свой ключ */
const PROJECT_TEXTS = {
  'callbacks.ticketNotFound': 'Проект не нашёл обращение',
  'callbacks.notYourTicket': 'Проект не отдаёт чужое обращение',
  'callbacks.alreadyClosed': 'Проект уже закрыл обращение',
  'callbacks.thanksClosed': 'Проект благодарит за закрытие',
  'callbacks.closeError': 'Проект не смог закрыть обращение',
};

type MockContext = {
  project: ProjectScope;
  from: { id: number };
  callbackQuery: { data: string };
  answerCallbackQuery: Mock;
  api: { sendMessage: Mock };
};

describe('resolve', () => {
  let findById: Mock;
  let autoChangeStatus: Mock;
  let findProject: Mock;
  let ctx: MockContext;

  const visitor = {
    id: 'user-1',
    projectId: PROJECT.projectId,
    tgUserId: BigInt(555),
    topicId: 342,
    status: 'IN_PROGRESS',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    findById = (await import('../../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    autoChangeStatus = (await import('../../../services/status.service.js'))
      .autoChangeStatus as Mock;
    findById.mockResolvedValue(visitor);
    autoChangeStatus.mockResolvedValue({ changed: true });

    findProject = (await import('../../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);

    ctx = {
      project: PROJECT,
      from: { id: 555 },
      callbackQuery: { data: 'resolve:user-1' },
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      api: { sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }) },
    };
  });

  describe('resolveCallbackHandler', () => {
    it('should tell the support group of the bot project that the client closed the ticket', async () => {
      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.thanksClosed });
      expect(autoChangeStatus).toHaveBeenCalledWith(
        { api: ctx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        visitor,
        'CLIENT_RESOLVED'
      );
      expect(ctx.api.sendMessage).toHaveBeenCalledWith(
        PROJECT.groupId,
        messages.resolve.clientClosed,
        { message_thread_id: 342 }
      );
    });

    it('should close the ticket without a topic note when the project has no support group', async () => {
      ctx.project = { ...PROJECT, groupId: null };
      const { logger } = await import('../../../utils/logger.js');

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(autoChangeStatus).toHaveBeenCalledWith(null, visitor, 'CLIENT_RESOLVED');
      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.thanksClosed });
      expect(ctx.api.sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT.projectId, userId: 'user-1' }),
        'Project has no support group, resolve note not sent'
      );
    });

    it('should not close a ticket of another project', async () => {
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
        text: messages.callbacks.ticketNotFound,
      });
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should not close a ticket of another visitor', async () => {
      ctx.from = { id: 777 };

      await resolveCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: messages.callbacks.notYourTicket });
      expect(autoChangeStatus).not.toHaveBeenCalled();
    });

    it('should answer the ticket button with the text of the project in every case', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      // Обращение принадлежит другому проекту
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });
      await resolveCallbackHandler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект не нашёл обращение',
      });

      // Кнопку нажал не владелец обращения
      findById.mockResolvedValue(visitor);
      ctx.from = { id: 777 };
      await resolveCallbackHandler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект не отдаёт чужое обращение',
      });

      // Обращение уже закрыто
      ctx.from = { id: 555 };
      findById.mockResolvedValue({ ...visitor, status: 'CLOSED' });
      await resolveCallbackHandler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект уже закрыл обращение',
      });

      // Обращение закрылось
      findById.mockResolvedValue(visitor);
      await resolveCallbackHandler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект благодарит за закрытие',
      });

      // Закрыть не вышло
      autoChangeStatus.mockResolvedValue({ changed: false });
      await resolveCallbackHandler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект не смог закрыть обращение',
      });

      // Три отказа не дошли до закрытия
      expect(autoChangeStatus).toHaveBeenCalledTimes(2);
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
    });
  });
});
