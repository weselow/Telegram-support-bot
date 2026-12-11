import { supportDeskOf, type BotContext } from '../context.js';
import { GrammyError } from 'grammy';
import type { User } from '../../generated/prisma/client.js';
import { findUserByTgId } from '../../services/ticket.service.js';
import {
  acceptVisitorMessage,
  visitorMessageFromTelegram,
} from '../../services/visitor-message.service.js';
import { checkRateLimit } from '../../services/rate-limit.service.js';
import { handleOnboarding } from './onboarding.js';
import { setOnboardingState } from '../../services/onboarding.service.js';
import { buildPhoneConfirmKeyboard, buildPhoneConfirmMessage } from './phone.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';
import { logger } from '../../utils/logger.js';
import { captureError, addBreadcrumb } from '../../config/sentry.js';
import { recordProjectEvent } from '../../services/project-event.service.js';

export async function privateMessageHandler(ctx: BotContext): Promise<void> {
  if (!ctx.from || !ctx.message) {
    return;
  }

  // Contact messages are handled by contactHandler
  if (ctx.message.contact) {
    return;
  }

  addBreadcrumb('message', 'Incoming private message', 'info', {
    tgUserId: ctx.from.id,
    messageType: ctx.message.text ? 'text' : 'media',
  });

  const tgUserId = BigInt(ctx.from.id);

  // Check rate limit before processing
  const rateLimitResult = await checkRateLimit(tgUserId);
  if (!rateLimitResult.allowed) {
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'rateLimitError'));
    return;
  }

  // Check if user is in onboarding flow
  const handledByOnboarding = await handleOnboarding(ctx);
  if (handledByOnboarding) {
    return;
  }

  // Get existing user
  const user = await findUserByTgId(ctx.project.projectId, tgUserId);

  if (!user?.topicId) {
    // User has no ticket yet and is not in onboarding
    // This can happen if they skip /start and write directly
    // Start onboarding and send welcome
    await setOnboardingState(ctx.project.projectId, tgUserId, { step: 'awaiting_question' });
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'welcome'));
    return;
  }

  const desk = supportDeskOf(ctx);
  if (desk === null) {
    await refuseWithoutSupportGroup(ctx, user.id);
    return;
  }

  try {
    // Переоткрытие, показ сотрудникам, запись и смена статуса — общие для всех каналов
    const { record, reopened } = await acceptVisitorMessage(
      desk,
      user,
      user.topicId,
      visitorMessageFromTelegram(ctx.message)
    );

    if (reopened) {
      await askPhoneConfirmation(ctx, user);
    }

    if (record === null) {
      await ctx.reply(await getVisitorText(ctx.project.projectId, 'unsupportedMessageType'));
    }
  } catch (error) {
    captureError(error, { tgUserId: String(ctx.from.id), userId: user.id, action: 'mirrorMessage' });

    if (error instanceof GrammyError) {
      if (error.error_code === 429) {
        const retryAfter = error.parameters.retry_after ?? 'unknown';
        logger.warn({ tgUserId: ctx.from.id, retryAfter }, 'Telegram rate limit hit (429)');
        await ctx.reply(await getVisitorText(ctx.project.projectId, 'rateLimitError'));
        return;
      }
      if (error.error_code === 403) {
        logger.error({ topicId: user.topicId }, 'Bot removed from support group or topic deleted');
        await recordProjectEvent(ctx.project.projectId, { kind: 'GROUP', code: 'GROUP_ACCESS_LOST', severity: 'ERROR' });
        await ctx.reply(await getVisitorText(ctx.project.projectId, 'technicalError'));
        return;
      }
    }

    logger.error({ error, tgUserId: ctx.from.id }, 'Failed to mirror message');
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'deliveryFailed'));
  }
}

/**
 * Группу поддержки у проекта отвязали: сообщение некуда показать сотрудникам.
 * Как и при потерянной группе — «технические проблемы», а не «не доставлено»:
 * повтор не поможет, пока владелец не привяжет группу.
 */
async function refuseWithoutSupportGroup(ctx: BotContext, userId: string): Promise<void> {
  logger.warn(
    { projectId: ctx.project.projectId, userId },
    'Project has no support group, visitor message not accepted'
  );
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'technicalError'));
}

/**
 * Просьба подтвердить телефон после переоткрытия. Сообщение посетителя к этому
 * моменту уже показано сотрудникам и записано, поэтому сбой здесь не должен
 * превращаться в «не доставлено»: посетитель отправил бы его ещё раз.
 */
async function askPhoneConfirmation(
  ctx: BotContext,
  user: Pick<User, 'id' | 'projectId' | 'phone'>
): Promise<void> {
  try {
    await ctx.reply(await buildPhoneConfirmMessage(user.projectId, user.phone), {
      reply_markup: buildPhoneConfirmKeyboard(user.id, !!user.phone),
    });
  } catch (error) {
    logger.error({ error, userId: user.id }, 'Failed to ask for phone confirmation');
    captureError(error, { userId: user.id, action: 'askPhoneConfirmation' });
  }
}
