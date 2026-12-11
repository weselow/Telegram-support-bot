import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import type { Project } from '../../../generated/prisma/client.js';
import {
  handleOnboarding,
  handleOnboardingCallback,
  handleOnboardingContact,
} from '../onboarding.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../services/project-event.service.js', () => ({ recordProjectEvent: vi.fn(), recordTelegramFailure: vi.fn() }));

vi.mock('../../../services/onboarding.service.js', () => ({
  getOnboardingState: vi.fn(),
  setOnboardingState: vi.fn(),
  clearOnboardingState: vi.fn(),
}));

vi.mock('../../../services/ticket.service.js', () => ({
  findUserByTgId: vi.fn(),
  createTicket: vi.fn(),
}));

vi.mock('../../../services/topic.service.js', () => ({
  openSupportTicket: vi.fn(),
}));

vi.mock('../../../services/sla.service.js', () => ({
  startSlaTimers: vi.fn(),
  cancelAllSlaTimers: vi.fn(),
}));

vi.mock('../../../services/visitor-message.service.js', () => ({
  acceptVisitorMessage: vi.fn(),
  visitorMessageFromTelegram: vi.fn((message: { text?: string }) => ({
    channel: 'TELEGRAM',
    text: message.text ?? '',
    telegramMessage: message,
  })),
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: {
    updateSourceUrl: vi.fn(),
    findByTgUserId: vi.fn(),
    updatePhone: vi.fn(),
  },
}));

vi.mock('../../../db/repositories/event.repository.js', () => ({
  eventRepository: {
    create: vi.fn(),
  },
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
  name: 'Магазин',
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

/** Свои тексты проекта: по ним видно, что каждое место отправки берёт свой ключ */
const PROJECT_TEXTS = {
  'onboarding.ticketCreated': 'Проект принял вопрос',
  'onboarding.askPhoneNew': 'Проект просит телефон',
  'onboarding.askPhoneExisting': 'Проект помнит номер {phone}',
  'onboarding.askPhoneChange': 'Проект ждёт новый номер',
  'onboarding.keepOldPhoneHint': 'Проект предлагает оставить прежний номер',
  'onboarding.phoneSaved': 'Проект сохранил номер',
  'onboarding.phoneSkipped': 'Проект понял: не сейчас',
  'onboarding.phoneConfirmed': 'Проект рад старому номеру',
  'phone.wrongContact': 'Проект ждёт свой контакт',
  'ticketCreateError': 'Проект не открыл обращение',
  'deliveryFailed': 'Проект не доставил',
  'unsupportedMessageType': 'Проект не понял сообщение',
  'callbacks.userNotFound': 'Проект не нашёл посетителя',
};

type MockContext = {
  project: ProjectScope;
  from: { id: number; is_bot: boolean; first_name: string; username?: string };
  message: { message_id: number; text?: string };
  api: Record<string, Mock>;
  reply: Mock;
};

describe('onboarding', () => {
  let getOnboardingState: Mock;
  let setOnboardingState: Mock;
  let clearOnboardingState: Mock;
  let findUserByTgId: Mock;
  let createTicket: Mock;
  let openSupportTicket: Mock;
  let acceptVisitorMessage: Mock;
  let updateSourceUrl: Mock;
  let findProject: Mock;
  let mockCtx: MockContext;

  const closedUser = {
    id: 'user-5',
    topicId: 342,
    phone: null,
    status: 'CLOSED',
    webSessionId: null,
  };

  const newUser = {
    id: 'user-1',
    topicId: 501,
    phone: null,
    status: 'NEW',
    webSessionId: null,
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const onboardingService = await import('../../../services/onboarding.service.js');
    getOnboardingState = onboardingService.getOnboardingState as Mock;
    setOnboardingState = onboardingService.setOnboardingState as Mock;
    clearOnboardingState = onboardingService.clearOnboardingState as Mock;

    const ticketService = await import('../../../services/ticket.service.js');
    findUserByTgId = ticketService.findUserByTgId as Mock;
    createTicket = ticketService.createTicket as Mock;

    const topicService = await import('../../../services/topic.service.js');
    openSupportTicket = topicService.openSupportTicket as Mock;

    const visitorMessageService = await import('../../../services/visitor-message.service.js');
    acceptVisitorMessage = visitorMessageService.acceptVisitorMessage as Mock;

    const userRepo = await import('../../../db/repositories/user.repository.js');
    updateSourceUrl = userRepo.userRepository.updateSourceUrl as Mock;

    findProject = (await import('../../../db/repositories/project.repository.js'))
      .projectRepository.findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);

    getOnboardingState.mockResolvedValue({ step: 'awaiting_question' });
    findUserByTgId.mockResolvedValue(null);
    createTicket.mockResolvedValue(newUser);
    openSupportTicket.mockResolvedValue({ visitor: newUser, topicId: 501, created: true });
    acceptVisitorMessage.mockResolvedValue({ record: { id: 'map-1' }, reopened: false });
    setOnboardingState.mockResolvedValue(undefined);

    mockCtx = {
      project: PROJECT,
      from: { id: 123456, is_bot: false, first_name: 'TestUser', username: 'testuser' },
      message: { message_id: 42, text: 'просто тестовый вопрос' },
      api: { sendMessage: vi.fn<() => Promise<unknown>>().mockResolvedValue({ message_id: 900 }) },
      reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
    };
  });

  describe('handleOnboarding', () => {
    it('should read the state and look the visitor up in the bot project', async () => {
      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(getOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
      expect(findUserByTgId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should finish onboarding of the bot project when the phone is skipped by text', async () => {
      getOnboardingState.mockResolvedValue({ step: 'awaiting_phone' });
      mockCtx.message.text = messages.buttons.onboardingSkipPhone;

      const handled = await handleOnboarding(mockCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should ask a visitor with a phone to confirm it in the bot project', async () => {
      findUserByTgId.mockResolvedValue({ ...closedUser, phone: '+79001234567' });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({ step: 'confirming_phone' }),
      );
    });

    it.each([
      ['a new visitor', null],
      ['a returning visitor', closedUser],
    ])('should not open a ticket for %s when the project has no support group', async (_, user) => {
      findUserByTgId.mockResolvedValue(user);
      mockCtx.project = { ...PROJECT, groupId: null };
      const { clearOnboardingState } = await import('../../../services/onboarding.service.js');
      const { logger } = await import('../../../utils/logger.js');

      const handled = await handleOnboarding(mockCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(openSupportTicket).not.toHaveBeenCalled();
      expect(acceptVisitorMessage).not.toHaveBeenCalled();
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.ticketCreateError);
      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT.projectId }),
        'Project has no support group, ticket not opened'
      );
    });

    it('should accept the first question through the core for a new user', async () => {
      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).toHaveBeenCalledWith({ api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId }, newUser, 501, {
        channel: 'TELEGRAM',
        text: 'просто тестовый вопрос',
        telegramMessage: mockCtx.message,
      });
    });

    it('should open the ticket for support before accepting the question', async () => {
      await handleOnboarding(mockCtx as unknown as BotContext);

      const openOrder = openSupportTicket.mock.invocationCallOrder[0] ?? 0;
      const acceptOrder = acceptVisitorMessage.mock.invocationCallOrder[0] ?? 0;
      expect(openOrder).toBeLessThan(acceptOrder);
    });

    it('should open the ticket under the Telegram name of the visitor with the page and ip', async () => {
      getOnboardingState.mockResolvedValue({
        step: 'awaiting_question',
        sourceUrl: 'https://example.com/page',
        sourceCity: 'Саратов',
        ip: '95.104.176.112',
      });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(openSupportTicket).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        expect.objectContaining({
          visitorKey: 'tg:123456',
          topicName: 'TestUser (123456)',
          card: {
            sourceUrl: 'https://example.com/page',
            sourceCity: 'Саратов',
            sourceIp: '95.104.176.112',
          },
        }),
      );
    });

    it('should create the visitor together with the topic number', async () => {
      getOnboardingState.mockResolvedValue({
        step: 'awaiting_question',
        sourceUrl: 'https://example.com/page',
        sourceCity: 'Саратов',
      });
      await handleOnboarding(mockCtx as unknown as BotContext);
      const options = openSupportTicket.mock.calls[0]?.[1] as {
        saveTopic: (topicId: number) => Promise<unknown>;
      };

      const saved = await options.saveTopic(501);

      expect(saved).toBe(newUser);
      expect(createTicket).toHaveBeenCalledWith({
        projectId: PROJECT.projectId,
        tgUserId: BigInt(123456),
        tgUsername: 'testuser',
        tgFirstName: 'TestUser',
        topicId: 501,
        question: 'просто тестовый вопрос',
        sourceUrl: 'https://example.com/page',
        sourceCity: 'Саратов',
      });
    });

    it('should look the visitor up by the Telegram id when re-reading under the lock', async () => {
      await handleOnboarding(mockCtx as unknown as BotContext);
      const options = openSupportTicket.mock.calls[0]?.[1] as {
        findVisitor: () => Promise<unknown>;
      };
      findUserByTgId.mockClear();

      await options.findVisitor();

      expect(findUserByTgId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should go on with the ticket a parallel message has already opened', async () => {
      const parallelUser = { ...newUser, topicId: 777 };
      openSupportTicket.mockResolvedValue({ visitor: parallelUser, topicId: 777, created: false });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        parallelUser,
        777,
        expect.anything(),
      );
      expect(mockCtx.reply).not.toHaveBeenCalledWith(messages.ticketCreateError);
    });

    it('should keep asking for the phone after accepting the question', async () => {
      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.onboarding.ticketCreated);
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({ step: 'awaiting_phone' }),
      );
    });

    it('should confirm the question and ask for the phone with the texts of the project of the bot', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply.mock.calls.map((call) => call[0])).toEqual([
        'Проект принял вопрос',
        'Проект просит телефон',
      ]);
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
    });

    it('should put the phone into the text of the project', async () => {
      findUserByTgId.mockResolvedValue({ ...closedUser, phone: '+79001234567' });
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(
        'Проект помнит номер +79001234567',
        expect.anything()
      );
    });

    it('should skip the phone by text with the text of the project', async () => {
      getOnboardingState.mockResolvedValue({ step: 'awaiting_phone' });
      mockCtx.message.text = messages.buttons.onboardingSkipPhone;
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('Проект понял: не сейчас', expect.anything());
    });

    it('should report a failed opening with the text of the project', async () => {
      openSupportTicket.mockRejectedValue(new Error('Telegram unavailable'));
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply.mock.calls.map((call) => call[0])).toEqual([
        'Проект не открыл обращение',
      ]);
    });

    it('should report a failed delivery with the text of the project', async () => {
      acceptVisitorMessage.mockRejectedValue(new Error('Topic deleted'));
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply.mock.calls.map((call) => call[0])).toContain('Проект не доставил');
    });

    it('should report an unsupported message with the text of the project', async () => {
      acceptVisitorMessage.mockResolvedValue({ record: null, reopened: false });
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply.mock.calls.map((call) => call[0])).toContain('Проект не понял сообщение');
    });

    it('should accept the question for an existing user', async () => {
      const existingUser = {
        id: 'user-2',
        topicId: 340,
        phone: '+79001234567',
        status: 'IN_PROGRESS',
        webSessionId: null,
      };
      findUserByTgId.mockResolvedValue(existingUser);

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(openSupportTicket).not.toHaveBeenCalled();
      expect(acceptVisitorMessage).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        existingUser,
        340,
        expect.objectContaining({ telegramMessage: mockCtx.message }),
      );
    });

    it('should hand a closed ticket of a returning client to the core to reopen', async () => {
      const eventRepo = await import('../../../db/repositories/event.repository.js');
      findUserByTgId.mockResolvedValue(closedUser);
      acceptVisitorMessage.mockResolvedValue({ record: { id: 'map-1' }, reopened: true });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).toHaveBeenCalledTimes(1);
      expect(acceptVisitorMessage).toHaveBeenCalledWith(
        { api: mockCtx.api, projectId: PROJECT.projectId, groupId: PROJECT.groupId },
        closedUser,
        342,
        expect.anything(),
      );
      expect(eventRepo.eventRepository.create).not.toHaveBeenCalled();
      expect(mockCtx.api.sendMessage).not.toHaveBeenCalled();
    });

    it('should update source url before accepting the question for an existing user', async () => {
      getOnboardingState.mockResolvedValue({
        step: 'awaiting_question',
        sourceUrl: 'https://example.com/page',
      });
      findUserByTgId.mockResolvedValue({
        id: 'user-2',
        topicId: 340,
        phone: null,
        status: 'IN_PROGRESS',
        webSessionId: null,
      });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(updateSourceUrl).toHaveBeenCalledWith('user-2', 'https://example.com/page');
      const updateOrder = updateSourceUrl.mock.invocationCallOrder[0] ?? 0;
      const acceptOrder = acceptVisitorMessage.mock.invocationCallOrder[0] ?? 0;
      expect(updateOrder).toBeLessThan(acceptOrder);
    });

    it('should not accept the question when the user has no topic', async () => {
      findUserByTgId.mockResolvedValue({
        id: 'user-4',
        topicId: null,
        phone: null,
        status: 'NEW',
        webSessionId: 'web-session-2',
      });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).not.toHaveBeenCalled();
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.onboarding.ticketCreated);
    });

    it('should notify the user when the message type is not supported', async () => {
      acceptVisitorMessage.mockResolvedValue({ record: null, reopened: false });

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.unsupportedMessageType);
    });

    it('should report an error and skip the question when the topic cannot be created', async () => {
      openSupportTicket.mockRejectedValue(new Error('Telegram unavailable'));

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(acceptVisitorMessage).not.toHaveBeenCalled();
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.ticketCreateError);
      expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should ignore messages when onboarding is not started', async () => {
      getOnboardingState.mockResolvedValue(null);

      const handled = await handleOnboarding(mockCtx as unknown as BotContext);

      expect(handled).toBe(false);
      expect(acceptVisitorMessage).not.toHaveBeenCalled();
    });

    it('should keep the ticket and continue the flow when accepting the question fails', async () => {
      findUserByTgId.mockResolvedValue(closedUser);
      acceptVisitorMessage.mockRejectedValue(new Error('Topic deleted'));

      await handleOnboarding(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith(messages.deliveryFailed);
      expect(mockCtx.reply).not.toHaveBeenCalledWith(messages.ticketCreateError);
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({ step: 'awaiting_phone' }),
      );
    });
  });

  describe('handleOnboardingContact', () => {
    let findByTgUserId: Mock;
    let contactCtx: MockContext & { message: { contact: { user_id: number; phone_number: string } } };

    beforeEach(async () => {
      const userRepo = await import('../../../db/repositories/user.repository.js');
      findByTgUserId = userRepo.userRepository.findByTgUserId as Mock;
      findByTgUserId.mockResolvedValue(newUser);
      getOnboardingState.mockResolvedValue({ step: 'awaiting_phone' });
      contactCtx = {
        ...mockCtx,
        message: { message_id: 43, contact: { user_id: 123456, phone_number: '+79001112233' } },
      };
    });

    it('should save the phone and finish onboarding in the bot project', async () => {
      const handled = await handleOnboardingContact(contactCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(getOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
      expect(findByTgUserId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
      expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should finish onboarding in the bot project when the visitor is not found', async () => {
      findByTgUserId.mockResolvedValue(null);

      const handled = await handleOnboardingContact(contactCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(contactCtx.reply).not.toHaveBeenCalled();
      expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
    });

    it('should refuse a foreign contact with the text of the project', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });
      contactCtx.message.contact.user_id = 999;

      const handled = await handleOnboardingContact(contactCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(contactCtx.reply).toHaveBeenCalledWith('Проект ждёт свой контакт');
    });

    it('should save the phone with the text of the project', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboardingContact(contactCtx as unknown as BotContext);

      expect(contactCtx.reply).toHaveBeenCalledWith('Проект сохранил номер', expect.anything());
    });
  });

  describe('handleOnboardingCallback', () => {
    let findByTgUserId: Mock;
    let callbackCtx: MockContext & {
      callbackQuery: { data: string };
      answerCallbackQuery: Mock;
      editMessageReplyMarkup: Mock;
    };

    beforeEach(async () => {
      const userRepo = await import('../../../db/repositories/user.repository.js');
      findByTgUserId = userRepo.userRepository.findByTgUserId as Mock;
      findByTgUserId.mockResolvedValue({ ...newUser, phone: '+79001234567' });
      getOnboardingState.mockResolvedValue({ step: 'confirming_phone' });
      callbackCtx = {
        ...mockCtx,
        callbackQuery: { data: '' },
        answerCallbackQuery: vi.fn().mockResolvedValue(true),
        editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
      };
    });

    it.each([['onboard_phone_skip'], ['onboard_phone_yes'], ['onboard_phone_keep']])(
      'should finish onboarding in the bot project on %s',
      async (data) => {
        callbackCtx.callbackQuery.data = data;

        const handled = await handleOnboardingCallback(callbackCtx as unknown as BotContext);

        expect(handled).toBe(true);
        expect(getOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
        expect(findByTgUserId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
        expect(clearOnboardingState).toHaveBeenCalledWith(PROJECT.projectId, BigInt(123456));
      },
    );

    it('should wait for a new phone in the bot project on onboard_phone_change', async () => {
      callbackCtx.callbackQuery.data = 'onboard_phone_change';

      await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({ step: 'awaiting_phone' }),
      );
    });

    it('should send the keep-old button under a text of its own', async () => {
      callbackCtx.callbackQuery.data = 'onboard_phone_change';

      await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      expect(callbackCtx.reply.mock.calls).toEqual([
        [messages.onboarding.askPhoneChange, expect.anything()],
        [
          messages.onboarding.keepOldPhoneHint,
          {
            reply_markup: {
              inline_keyboard: [
                [{ text: messages.buttons.onboardingKeepOld, callback_data: 'onboard_phone_keep' }],
              ],
            },
          },
        ],
      ]);
    });

    // Telegram не принимает сообщение с пустым текстом: кнопка под ним до посетителя не доходит
    it.each([
      ['onboard_phone_skip'],
      ['onboard_phone_yes'],
      ['onboard_phone_change'],
      ['onboard_phone_keep'],
    ])('should send no empty text on %s', async (data) => {
      callbackCtx.callbackQuery.data = data;

      await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      const texts = callbackCtx.reply.mock.calls.map((call) => call[0]);
      expect(texts.length).toBeGreaterThan(0);
      for (const text of texts) {
        expect(text, data).toMatch(/\S/);
      }
    });

    it('should answer a button of a missing visitor with the text of the project', async () => {
      callbackCtx.callbackQuery.data = 'onboard_phone_yes';
      findByTgUserId.mockResolvedValue(null);
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      const handled = await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      expect(handled).toBe(true);
      expect(callbackCtx.answerCallbackQuery).toHaveBeenCalledWith({
        text: 'Проект не нашёл посетителя',
      });
      expect(callbackCtx.editMessageReplyMarkup).not.toHaveBeenCalled();
    });

    it.each([
      ['onboard_phone_skip', 'Проект понял: не сейчас'],
      ['onboard_phone_yes', 'Проект рад старому номеру'],
      ['onboard_phone_change', 'Проект ждёт новый номер'],
      ['onboard_phone_keep', 'Проект рад старому номеру'],
    ])('should answer %s with the text of the project', async (data, text) => {
      callbackCtx.callbackQuery.data = data;
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      expect(callbackCtx.reply.mock.calls.map((call) => call[0])).toContain(text);
    });

    it('should offer to keep the old phone with the text of the project', async () => {
      callbackCtx.callbackQuery.data = 'onboard_phone_change';
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await handleOnboardingCallback(callbackCtx as unknown as BotContext);

      expect(callbackCtx.reply.mock.calls.map((call) => call[0])).toEqual([
        'Проект ждёт новый номер',
        'Проект предлагает оставить прежний номер',
      ]);
    });
  });
});
