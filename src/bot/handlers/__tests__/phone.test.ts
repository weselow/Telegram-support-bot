import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { BotContext } from '../../context.js';
import type { Project } from '../../../generated/prisma/client.js';
import {
  buildPhoneConfirmMessage,
  contactHandler,
  phoneChangeHandler,
  phoneConfirmHandler,
} from '../phone.js';
import { messages } from '../../../config/messages.js';

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(), findByTgUserId: vi.fn(), updatePhone: vi.fn() },
}));

vi.mock('../../../db/repositories/event.repository.js', () => ({
  eventRepository: { create: vi.fn() },
}));

vi.mock('../onboarding.js', () => ({
  handleOnboardingContact: vi.fn(),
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
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1001234567890 };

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
  'phone.requestWithPhone': 'Проект помнит номер {phone}',
  'phone.requestWithoutPhone': 'Проект просит номер',
  'phone.sendContact': 'Проект ждёт контакт',
  'phone.wrongContact': 'Проект ждёт свой контакт',
  'phone.noTicket': 'Проект не нашёл обращение',
  'phone.alreadySaved': 'Проект уже знает номер',
  'phone.updated': 'Проект запомнил новый номер',
  'callbacks.userNotFound': 'Проект не нашёл посетителя',
  'callbacks.notYourTicket': 'Проект не отдаёт чужой номер',
  'callbacks.phoneConfirmed': 'Проект благодарит за номер',
};

describe('phone', () => {
  let findById: Mock;
  let findProject: Mock;
  let ctx: {
    project: typeof PROJECT;
    from: { id: number };
    callbackQuery: { data: string };
    answerCallbackQuery: Mock;
    editMessageReplyMarkup: Mock;
    reply: Mock;
  };

  const visitor = { id: 'user-1', projectId: PROJECT.projectId, tgUserId: BigInt(555), phone: '+7' };

  beforeEach(async () => {
    vi.clearAllMocks();
    findById = (await import('../../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    findById.mockResolvedValue(visitor);

    findProject = (await import('../../../db/repositories/project.repository.js'))
      .projectRepository.findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);

    ctx = {
      project: PROJECT,
      from: { id: 555 },
      callbackQuery: { data: '' },
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
      reply: vi.fn().mockResolvedValue({}),
    };
  });

  describe.each([
    ['phoneConfirmHandler', phoneConfirmHandler, 'phone_confirm:user-1'],
    ['phoneChangeHandler', phoneChangeHandler, 'phone_change:user-1'],
  ])('%s', (_, handler, data) => {
    beforeEach(() => {
      ctx.callbackQuery.data = data;
    });

    it('should serve the visitor of the bot project', async () => {
      await handler(ctx as unknown as BotContext);

      expect(ctx.editMessageReplyMarkup).toHaveBeenCalled();
    });

    it('should treat a visitor of another project as not found', async () => {
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });

      await handler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
        text: messages.callbacks.userNotFound,
      });
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
      expect(ctx.reply).not.toHaveBeenCalled();
    });

    it('should answer the refusals with the text of the project', async () => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      // Посетитель другого проекта
      findById.mockResolvedValue({ ...visitor, projectId: PROJECT.projectId + 1 });
      await handler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект не нашёл посетителя',
      });

      // Кнопку нажал не владелец номера
      findById.mockResolvedValue(visitor);
      ctx.from = { id: 777 };
      await handler(ctx as unknown as BotContext);
      expect(ctx.answerCallbackQuery).toHaveBeenLastCalledWith({
        text: 'Проект не отдаёт чужой номер',
      });
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
      expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
      expect(ctx.reply).not.toHaveBeenCalled();
    });
  });

  describe('buildPhoneConfirmMessage', () => {
    it('should name the phone of the visitor', async () => {
      await expect(buildPhoneConfirmMessage(PROJECT.projectId, '+79990000000')).resolves.toBe(
        messages.phone.requestWithPhone.replace('{phone}', '+79990000000')
      );
    });

    it('should ask for the phone when the visitor has none', async () => {
      await expect(buildPhoneConfirmMessage(PROJECT.projectId, null)).resolves.toBe(
        messages.phone.requestWithoutPhone
      );
    });

    it.each([
      ['+79990000000', 'Проект помнит номер +79990000000'],
      [null, 'Проект просит номер'],
    ])('should take the text of %s from the project of the visitor', async (phone, text) => {
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await expect(buildPhoneConfirmMessage(PROJECT.projectId, phone)).resolves.toBe(text);
      expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
    });
  });

  describe('phoneConfirmHandler', () => {
    it('should confirm the phone with the text of the project', async () => {
      ctx.callbackQuery.data = 'phone_confirm:user-1';
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await phoneConfirmHandler(ctx as unknown as BotContext);

      expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Проект благодарит за номер' });
    });
  });

  describe('phoneChangeHandler', () => {
    it('should ask for the contact with the text of the project', async () => {
      ctx.callbackQuery.data = 'phone_change:user-1';
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      await phoneChangeHandler(ctx as unknown as BotContext);

      expect(ctx.reply.mock.calls.map((call) => call[0])).toEqual(['Проект ждёт контакт']);
    });
  });

  describe('contactHandler', () => {
    function contactCtx(userId: number, phone: string) {
      return { ...ctx, message: { message_id: 1, contact: { user_id: userId, phone_number: phone } } };
    }

    it('should save the phone of the visitor found in the bot project', async () => {
      const repo = (await import('../../../db/repositories/user.repository.js')).userRepository;
      const findByTgUserId = repo.findByTgUserId as Mock;
      findByTgUserId.mockResolvedValue(visitor);
      const ctxWithContact = contactCtx(555, '+79001112233');

      await contactHandler(ctxWithContact as unknown as BotContext);

      expect(findByTgUserId).toHaveBeenCalledWith(PROJECT.projectId, BigInt(555));
      expect(repo.updatePhone).toHaveBeenCalledWith('user-1', '+79001112233');
      expect(ctx.reply).toHaveBeenCalledWith(messages.phone.updated);
    });

    it('should take every answer to the visitor from the texts of the project', async () => {
      const repo = (await import('../../../db/repositories/user.repository.js')).userRepository;
      const findByTgUserId = repo.findByTgUserId as Mock;
      findProject.mockResolvedValue({ ...PROJECT_ROW, texts: PROJECT_TEXTS });

      // Чужой контакт: посетителя ещё не искали
      await contactHandler(contactCtx(999, '+79001112233') as unknown as BotContext);
      expect(ctx.reply).toHaveBeenLastCalledWith('Проект ждёт свой контакт');

      // Посетителя нет в проекте бота
      findByTgUserId.mockResolvedValue(null);
      await contactHandler(contactCtx(555, '+79001112233') as unknown as BotContext);
      expect(ctx.reply).toHaveBeenLastCalledWith('Проект не нашёл обращение');

      // Номер тот же, что уже сохранён
      findByTgUserId.mockResolvedValue(visitor);
      await contactHandler(contactCtx(555, '+7') as unknown as BotContext);
      expect(ctx.reply).toHaveBeenLastCalledWith('Проект уже знает номер');

      // Новый номер
      await contactHandler(contactCtx(555, '+79001112233') as unknown as BotContext);
      expect(ctx.reply).toHaveBeenLastCalledWith('Проект запомнил новый номер');
      expect(ctx.reply).toHaveBeenCalledTimes(4);
    });
  });
});
