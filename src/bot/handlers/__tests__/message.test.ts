import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import type { Project } from '../../../generated/prisma/client.js';
import { GrammyError } from 'grammy';
import { privateMessageHandler } from '../message.js';
import { messages } from '../../../config/messages.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

vi.mock('../../../services/ticket.service.js', () => ({
  findUserByTgId: vi.fn(),
}));

vi.mock('../../../services/visitor-message.service.js', () => ({
  acceptVisitorMessage: vi.fn(),
  visitorMessageFromTelegram: vi.fn((message: { text?: string }) => ({
    channel: 'TELEGRAM',
    text: message.text ?? '',
    telegramMessage: message,
  })),
}));

vi.mock('../../../services/rate-limit.service.js', () => ({
  checkRateLimit: vi.fn(),
}));

vi.mock('../../../services/onboarding.service.js', () => ({
  setOnboardingState: vi.fn(),
}));

vi.mock('../onboarding.js', () => ({
  handleOnboarding: vi.fn(),
}));

vi.mock('../phone.js', () => ({
  buildPhoneConfirmMessage: vi.fn(async () => 'phone-confirm-text'),
  buildPhoneConfirmKeyboard: vi.fn(() => ({ inline_keyboard: [] })),
}));

// Тексты посетителю читает настоящий visitor-texts.service: подменена только база
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1007000000007 };

/** Проект бота без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT_ROW: Project = {
  id: 7,
  accountId: 3,
  name: 'Dellshop.ru',
  publicKey: 'pk_00000000000000000000000000000007',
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

type MockContext = {
  project: ProjectScope;
  from: { id: number; is_bot: boolean; first_name: string };
  message: { message_id: number; text?: string };
  api: { sendMessage: Mock };
  reply: Mock;
};

describe('message', () => {
  let findUserByTgId: Mock;
  let acceptVisitorMessage: Mock;
  let checkRateLimit: Mock;
  let handleOnboarding: Mock;
  let findProject: Mock;
  let mockCtx: MockContext;

  const user = {
    id: 'user-1',
    topicId: 342,
    phone: '+79990000000',
    status: 'IN_PROGRESS',
    webSessionId: null,
  };

  const record = { id: 'map-1' };

  beforeEach(async () => {
    vi.clearAllMocks();

    const ticketService = await import('../../../services/ticket.service.js');
    findUserByTgId = ticketService.findUserByTgId as Mock;

    const visitorMessageService = await import('../../../services/visitor-message.service.js');
    acceptVisitorMessage = visitorMessageService.acceptVisitorMessage as Mock;

    const rateLimitService = await import('../../../services/rate-limit.service.js');
    checkRateLimit = rateLimitService.checkRateLimit as Mock;

    const onboardingHandler = await import('../onboarding.js');
    handleOnboarding = onboardingHandler.handleOnboarding as Mock;

    findProject = (await import('../../../db/repositories/project.repository.js'))
      .projectRepository.findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);

    checkRateLimit.mockResolvedValue({ allowed: true });
    handleOnboarding.mockResolvedValue(false);
    findUserByTgId.mockResolvedValue(user);
    acceptVisitorMessage.mockResolvedValue({ record, reopened: false });

    mockCtx = {
      project: PROJECT,
      from: { id: 123456, is_bot: false, first_name: 'TestUser' },
      message: { message_id: 42, text: 'второе сообщение клиента' },
      api: { sendMessage: vi.fn<() => Promise<unknown>>().mockResolvedValue({ message_id: 900 }) },
      reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
    };
  });

  describe('privateMessageHandler', () => {
    it('should not accept the message when the project has no support group', async () => {
      mockCtx.project = { ...PROJECT, groupId: null };
      const { logger } = await import('../../../utils/logger.js');

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).not.toHaveBeenCalled();
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.technicalError);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT.projectId, userId: 'user-1' }),
        'Project has no support group, visitor message not accepted'
      );
    });

    it('should accept the message through the core in the ticket topic', async () => {
      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTgId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));

      expect(acceptVisitorMessage).toHaveBeenCalledWith({ api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId }, user, 342, {
        channel: 'TELEGRAM',
        text: 'второе сообщение клиента',
        telegramMessage: mockCtx.message,
      });
    });

    it('should ask to confirm the phone after a reopen', async () => {
      acceptVisitorMessage.mockResolvedValue({ record, reopened: true });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('phone-confirm-text', {
        reply_markup: { inline_keyboard: [] },
      });
    });

    it('should not report a delivery failure when only the phone prompt fails', async () => {
      // Сообщение уже показано сотрудникам и записано: текст «не доставлено»
      // толкнул бы посетителя отправить его ещё раз, и в теме появился бы дубль
      acceptVisitorMessage.mockResolvedValue({ record, reopened: true });
      mockCtx.reply.mockRejectedValueOnce(new Error('Telegram unavailable'));

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).not.toHaveBeenCalledWith(messages.deliveryFailed);
    });

    it('should not ask to confirm the phone when nothing was reopened', async () => {
      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).not.toHaveBeenCalled();
    });

    it('should notify the user when the message type is not supported', async () => {
      acceptVisitorMessage.mockResolvedValue({ record: null, reopened: false });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.unsupportedMessageType);
    });

    it('should still ask for the phone when a reopened ticket got an unsupported message', async () => {
      acceptVisitorMessage.mockResolvedValue({ record: null, reopened: true });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenNthCalledWith(1, 'phone-confirm-text', {
        reply_markup: { inline_keyboard: [] },
      });
      expect(mockCtx.reply).toHaveBeenNthCalledWith(2, messages.unsupportedMessageType);
    });

    it('should report a delivery failure when accepting throws', async () => {
      acceptVisitorMessage.mockRejectedValue(new Error('Telegram unavailable'));

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.deliveryFailed);
    });

    it('should ask to wait when Telegram limits the bot', async () => {
      acceptVisitorMessage.mockRejectedValue(
        new GrammyError('Too Many Requests', {
          ok: false,
          error_code: 429,
          description: 'Too Many Requests',
          parameters: { retry_after: 5 },
        })
      );

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.rateLimitError);
    });

    it('should report a technical error when the bot lost the support group', async () => {
      acceptVisitorMessage.mockRejectedValue(
        new GrammyError('Forbidden', { ok: false, error_code: 403, description: 'Forbidden' })
      );

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.technicalError);
      expect(recordProjectEvent).toHaveBeenCalledWith(PROJECT.projectId, {
        kind: 'GROUP', code: 'GROUP_ACCESS_LOST', severity: 'ERROR',
      });
    });

    it('should start onboarding when the user has no ticket yet', async () => {
      const onboardingService = await import('../../../services/onboarding.service.js');
      findUserByTgId.mockResolvedValue(null);

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(onboardingService.setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        { step: 'awaiting_question' }
      );
      // Название проекта в приветствии — из проекта этого бота: посетитель видит
      // тот же текст, что и раньше
      expect(mockCtx.reply).toHaveBeenCalledWith(
        'Здравствуйте! Это поддержка Dellshop.ru. Напишите вопрос — обычно отвечаем за 15 минут. ' +
          'Можно отправить фото, видео или голосовое сообщение.'
      );
      expect(acceptVisitorMessage).not.toHaveBeenCalled();
    });

    it('should greet with the welcome text of the project of the bot', async () => {
      findUserByTgId.mockResolvedValue(null);
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: { welcome: 'Привет от проекта {site}' },
      });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('Привет от проекта Dellshop.ru');
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
    });

    it('should refuse the message with the text of the project when it has no support group', async () => {
      mockCtx.project = { ...PROJECT, groupId: null };
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: { technicalError: 'Проект временно не принимает сообщения' },
      });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('Проект временно не принимает сообщения');
    });

    it('should ask to wait with the text of the project when the rate limit is hit', async () => {
      checkRateLimit.mockResolvedValue({ allowed: false });
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: { rateLimitError: 'Проект просит подождать' } });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('Проект просит подождать');
    });

    it('should leave the message to the onboarding flow when it is active', async () => {
      handleOnboarding.mockResolvedValue(true);

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(findUserByTgId).not.toHaveBeenCalled();
      expect(acceptVisitorMessage).not.toHaveBeenCalled();
    });

    it('should refuse the message when the rate limit is hit', async () => {
      checkRateLimit.mockResolvedValue({ allowed: false });

      await privateMessageHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.rateLimitError);
      expect(acceptVisitorMessage).not.toHaveBeenCalled();
    });
  });
});
