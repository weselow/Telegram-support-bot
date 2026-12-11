import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import type { Project } from '../../../generated/prisma/client.js';
import { privateCallbackHandler } from '../private-callback.js';
import { messages } from '../../../config/messages.js';

vi.mock('../resolve.js', () => ({
  resolveCallbackHandler: vi.fn(),
}));

vi.mock('../phone.js', () => ({
  phoneConfirmHandler: vi.fn(),
  phoneChangeHandler: vi.fn(),
}));

vi.mock('../onboarding.js', () => ({
  handleOnboardingCallback: vi.fn(),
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
const PROJECT = { projectId: 1, connectionId: 'connection-1', groupId: -1001234567890 };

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

/** Свои тексты проекта: по ним видно, что ответ на кнопку берёт свой ключ */
const PROJECT_TEXTS = { 'callbacks.unknownCommand': 'Проект не понял кнопку' };

type MockContext = {
  project: ProjectScope;
  callbackQuery: { data: string };
  answerCallbackQuery: Mock;
};

describe('private-callback', () => {
  let findProject: Mock;
  let ctx: MockContext;

  beforeEach(async () => {
    vi.clearAllMocks();
    findProject = (await import('../../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);

    ctx = {
      project: PROJECT,
      callbackQuery: { data: 'something_else' },
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
    };
  });

  describe('privateCallbackHandler', () => {
    it('should answer an unknown button with the text from config/messages.json', async () => {
      await privateCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
        text: messages.callbacks.unknownCommand,
      });
    });

    it('should answer an unknown button with the text of the project', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await privateCallbackHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Проект не понял кнопку' });
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
    });
  });
});
