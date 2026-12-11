import { InlineKeyboard, Keyboard } from 'grammy';
import { supportDeskOf, type BotContext } from '../context.js';
import type {
  InlineKeyboardMarkup,
  Message,
  ReplyKeyboardMarkup,
  User as TelegramUser,
} from 'grammy/types';
import type { User } from '../../generated/prisma/client.js';
import { findUserByTgId, createTicket } from '../../services/ticket.service.js';
import { openSupportTicket } from '../../services/topic.service.js';
import type { SupportDesk } from '../../services/support-desk.js';
import {
  acceptVisitorMessage,
  visitorMessageFromTelegram,
} from '../../services/visitor-message.service.js';
import {
  getOnboardingState,
  setOnboardingState,
  clearOnboardingState,
  type OnboardingState,
} from '../../services/onboarding.service.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import { eventRepository } from '../../db/repositories/event.repository.js';
import { messages } from '../../config/messages.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';
import { logger } from '../../utils/logger.js';
import { captureError } from '../../config/sentry.js';

export function buildPhoneRequestKeyboard(
  hasPhone: boolean
): InlineKeyboardMarkup | ReplyKeyboardMarkup {
  if (hasPhone) {
    // User already has phone - ask to confirm or change
    return new InlineKeyboard()
      .text(messages.buttons.onboardingPhoneYes, 'onboard_phone_yes')
      .text(messages.buttons.onboardingPhoneChange, 'onboard_phone_change');
  }
  // New user - offer to send contact or skip
  return new InlineKeyboard().text(messages.buttons.onboardingSkipPhone, 'onboard_phone_skip');
}

export function buildContactKeyboard(): ReplyKeyboardMarkup {
  return new Keyboard()
    .requestContact(messages.buttons.onboardingSendPhone)
    .row()
    .text(messages.buttons.onboardingSkipPhone)
    .oneTime()
    .resized();
}

export function buildChangePhoneKeyboard(): InlineKeyboardMarkup | ReplyKeyboardMarkup {
  return new InlineKeyboard().text(messages.buttons.onboardingKeepOld, 'onboard_phone_keep');
}

/**
 * Handle onboarding flow for private messages.
 * Returns true if message was handled by onboarding, false otherwise.
 */
export async function handleOnboarding(ctx: BotContext): Promise<boolean> {
  if (!ctx.from || !ctx.message) {
    return false;
  }

  const tgUserId = BigInt(ctx.from.id);
  const state = await getOnboardingState(ctx.project.projectId, tgUserId);

  if (!state) {
    return false;
  }

  if (state.step === 'awaiting_question') {
    await handleAwaitingQuestion(ctx, tgUserId, state);
    return true;
  }

  if (state.step === 'awaiting_phone') {
    // Check if user clicked skip button (text message)
    if (ctx.message.text === messages.buttons.onboardingSkipPhone) {
      await handlePhoneSkip(ctx, tgUserId);
      return true;
    }
    // Other text messages during phone step - ignore (waiting for contact)
    return false;
  }

  // state.step === 'confirming_phone' - text messages ignored (use buttons)
  return false;
}

async function handlePhoneSkip(ctx: BotContext, tgUserId: bigint): Promise<void> {
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.phoneSkipped'), {
    reply_markup: { remove_keyboard: true },
  });
  await clearOnboardingState(ctx.project.projectId, tgUserId);
  logger.info({ tgUserId: String(tgUserId) }, 'Phone skipped during onboarding');
}

/**
 * Принять первый вопрос тем же порядком, что и любое сообщение посетителя:
 * переоткрыть закрытое обращение вернувшегося клиента, показать вопрос в теме,
 * записать в историю, снять автозакрытие и сменить статус. Телефон после
 * переоткрытия здесь не спрашивается — его онбординг спросит сам следующим шагом.
 *
 * Сбой не отменяет уже созданное обращение: пользователю предлагаем повторить
 * сообщение, а онбординг продолжается.
 */
async function mirrorQuestionToTopic(
  ctx: BotContext,
  desk: SupportDesk,
  message: Message,
  user: User
): Promise<void> {
  if (!user.topicId) {
    logger.warn({ userId: user.id }, 'Onboarding question not mirrored: user has no topic');
    return;
  }

  try {
    const { record } = await acceptVisitorMessage(
      desk,
      user,
      user.topicId,
      visitorMessageFromTelegram(message)
    );

    if (record === null) {
      await ctx.reply(await getVisitorText(ctx.project.projectId, 'unsupportedMessageType'));
    }
  } catch (error) {
    captureError(error, { userId: user.id, action: 'mirrorOnboardingQuestion' });
    logger.error({ error, userId: user.id }, 'Failed to mirror onboarding question to topic');
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'deliveryFailed'));
  }
}

/**
 * Открыть обращение нового посетителя лички. Посетитель появляется в базе сразу с номером
 * темы, поэтому тема создаётся раньше записи. Тему мог открыть параллельный вопрос того же
 * посетителя — тогда возвращается уже открытое обращение.
 */
async function openTelegramTicket(
  ctx: BotContext,
  desk: SupportDesk,
  from: TelegramUser,
  message: Message,
  state: OnboardingState
): Promise<User> {
  const tgUserId = BigInt(from.id);
  logger.info({ tgUserId: from.id }, 'New user from onboarding, creating topic');

  const { visitor } = await openSupportTicket(desk, {
    visitorKey: `tg:${String(from.id)}`,
    topicName: `${from.first_name} (${String(from.id)})`,
    card: { sourceUrl: state.sourceUrl, sourceCity: state.sourceCity, sourceIp: state.ip },
    findVisitor: () => findUserByTgId(ctx.project.projectId, tgUserId),
    saveTopic: (topicId) =>
      createTicket({
        projectId: ctx.project.projectId,
        tgUserId,
        tgUsername: from.username ?? null,
        tgFirstName: from.first_name,
        topicId,
        question: message.text,
        sourceUrl: state.sourceUrl,
        sourceCity: state.sourceCity,
      }),
  });

  return visitor;
}

/**
 * Группы поддержки у проекта нет — обращение открыть негде. Посетитель слышит
 * то же, что при любом отказе открытия; онбординг сбрасывается, как и там.
 */
async function refuseWithoutSupportGroup(ctx: BotContext, tgUserId: bigint): Promise<void> {
  logger.warn(
    { projectId: ctx.project.projectId, tgUserId: String(tgUserId) },
    'Project has no support group, ticket not opened'
  );
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'ticketCreateError'));
  await clearOnboardingState(ctx.project.projectId, tgUserId);
}

async function handleAwaitingQuestion(
  ctx: BotContext,
  tgUserId: bigint,
  state: OnboardingState
): Promise<void> {
  // ctx.from and ctx.message are guaranteed by handleOnboarding check
  const from = ctx.from;
  const message = ctx.message;
  if (!from || !message) {
    return;
  }

  const desk = supportDeskOf(ctx);
  if (desk === null) {
    await refuseWithoutSupportGroup(ctx, tgUserId);
    return;
  }

  // Check if user already exists
  const user = await findUserByTgId(ctx.project.projectId, tgUserId);

  try {
    let currentUser: User;

    if (user) {
      // Existing user - update source info if provided
      if (state.sourceUrl) {
        await userRepository.updateSourceUrl(user.id, state.sourceUrl);
      }
      currentUser = user;
    } else {
      currentUser = await openTelegramTicket(ctx, desk, from, message, state);
    }

    // Send confirmation
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.ticketCreated'));

    // Сам вопрос тоже должен уйти в тему: карточка его не содержит
    await mirrorQuestionToTopic(ctx, desk, message, currentUser);

    // Ask for phone
    const hasPhone = !!currentUser.phone;

    if (hasPhone && currentUser.phone) {
      // Ask to confirm existing phone
      await setOnboardingState(ctx.project.projectId, tgUserId, {
        ...state,
        step: 'confirming_phone',
      });
      await ctx.reply(
        await getVisitorText(ctx.project.projectId, 'onboarding.askPhoneExisting', {
          phone: currentUser.phone,
        }),
        { reply_markup: buildPhoneRequestKeyboard(true) }
      );
    } else {
      // Ask for new phone with contact button + skip option
      await setOnboardingState(ctx.project.projectId, tgUserId, {
        ...state,
        step: 'awaiting_phone',
      });
      await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.askPhoneNew'), {
        reply_markup: buildContactKeyboard(),
      });
    }
  } catch (error) {
    captureError(error, { tgUserId: String(from.id), action: 'onboardingCreateTicket' });
    logger.error({ error, tgUserId: from.id }, 'Failed to create ticket during onboarding');
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'ticketCreateError'));
    await clearOnboardingState(ctx.project.projectId, tgUserId);
  }
}

/**
 * Handle contact message during onboarding
 */
export async function handleOnboardingContact(ctx: BotContext): Promise<boolean> {
  if (!ctx.message?.contact || !ctx.from) {
    return false;
  }

  const tgUserId = BigInt(ctx.from.id);
  const state = await getOnboardingState(ctx.project.projectId, tgUserId);

  if (!state || (state.step !== 'awaiting_phone' && state.step !== 'confirming_phone')) {
    return false;
  }

  const contact = ctx.message.contact;

  // Verify the contact belongs to the sender
  if (contact.user_id !== ctx.from.id) {
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'phone.wrongContact'));
    return true;
  }

  const user = await userRepository.findByTgUserId(ctx.project.projectId, tgUserId);
  if (!user) {
    logger.warn({ tgUserId: ctx.from.id }, 'Onboarding contact received but user not found');
    await clearOnboardingState(ctx.project.projectId, tgUserId);
    return true;
  }

  const newPhone = contact.phone_number;
  const oldPhone = user.phone;

  if (oldPhone !== newPhone) {
    await userRepository.updatePhone(user.id, newPhone);
    await eventRepository.create({
      userId: user.id,
      eventType: 'PHONE_UPDATED',
      oldValue: oldPhone ?? undefined,
      newValue: newPhone,
    });
  }

  await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.phoneSaved'), {
    reply_markup: { remove_keyboard: true },
  });

  await clearOnboardingState(ctx.project.projectId, tgUserId);
  logger.info({ userId: user.id, phone: newPhone }, 'Phone saved during onboarding');

  return true;
}

/**
 * Handle callback queries during onboarding
 */
export async function handleOnboardingCallback(ctx: BotContext): Promise<boolean> {
  if (!ctx.callbackQuery?.data || !ctx.from) {
    return false;
  }

  const data = ctx.callbackQuery.data;

  if (!data.startsWith('onboard_phone_')) {
    return false;
  }

  const tgUserId = BigInt(ctx.from.id);
  const state = await getOnboardingState(ctx.project.projectId, tgUserId);

  if (!state) {
    await ctx.answerCallbackQuery();
    return true;
  }

  const user = await userRepository.findByTgUserId(ctx.project.projectId, tgUserId);
  if (!user) {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.userNotFound'),
    });
    return true;
  }

  if (data === 'onboard_phone_skip') {
    // Skip phone
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.phoneSkipped'), {
      reply_markup: { remove_keyboard: true },
    });
    await clearOnboardingState(ctx.project.projectId, tgUserId);
    logger.info({ userId: user.id }, 'Phone skipped during onboarding');
    return true;
  }

  if (data === 'onboard_phone_yes') {
    // Confirm existing phone
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.phoneConfirmed'));
    await clearOnboardingState(ctx.project.projectId, tgUserId);
    logger.info({ userId: user.id, phone: user.phone }, 'Phone confirmed during onboarding');
    return true;
  }

  if (data === 'onboard_phone_change') {
    // Want to change phone
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });

    await setOnboardingState(ctx.project.projectId, tgUserId, { ...state, step: 'awaiting_phone' });

    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.askPhoneChange'), {
      reply_markup: buildContactKeyboard(),
    });
    // В одном сообщении нельзя послать и клавиатуру контакта, и встроенную кнопку,
    // поэтому «Оставить старый» идёт отдельно, под своим текстом: пустой текст
    // Telegram не принимает
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.keepOldPhoneHint'), {
      reply_markup: buildChangePhoneKeyboard(),
    });
    return true;
  }

  if (data === 'onboard_phone_keep') {
    // Keep old phone
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } });
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'onboarding.phoneConfirmed'), {
      reply_markup: { remove_keyboard: true },
    });
    await clearOnboardingState(ctx.project.projectId, tgUserId);
    logger.info({ userId: user.id, phone: user.phone }, 'Old phone kept during onboarding');
    return true;
  }

  return false;
}
