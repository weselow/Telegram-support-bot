import { isVisitorOfBotProject, supportDeskOf, type BotContext } from '../context.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import { autoChangeStatus } from '../../services/status.service.js';
import { messages } from '../../config/messages.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';
import { logger } from '../../utils/logger.js';

function parseResolveCallback(data: string): string | null {
  const parts = data.split(':');
  if (parts.length !== 2 || parts[0] !== 'resolve') {
    return null;
  }
  return parts[1] ?? null;
}

/** Сотрудникам в тему: клиент сам закрыл обращение. Отказ — в журнал, закрытие уже состоялось */
async function notifyTopic(ctx: BotContext, userId: string, topicId: number): Promise<void> {
  const desk = supportDeskOf(ctx);
  if (desk === null) {
    logger.warn(
      { projectId: ctx.project.projectId, userId, topicId },
      'Project has no support group, resolve note not sent'
    );
    return;
  }

  try {
    await desk.api.sendMessage(desk.groupId, messages.resolve.clientClosed, {
      message_thread_id: topicId,
    });
  } catch (error) {
    logger.error({ error, userId, topicId }, 'Failed to send resolve notification');
  }
}

export async function resolveCallbackHandler(ctx: BotContext): Promise<void> {
  if (!ctx.callbackQuery?.data || !ctx.from) {
    return;
  }

  const userId = parseResolveCallback(ctx.callbackQuery.data);
  if (!userId) {
    return;
  }

  const user = await userRepository.findById(userId);
  if (!user || !isVisitorOfBotProject(ctx, user)) {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.ticketNotFound'),
    });
    return;
  }

  // Verify the callback is from the ticket owner
  if (user.tgUserId !== BigInt(ctx.from.id)) {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.notYourTicket'),
    });
    return;
  }

  if (user.status === 'CLOSED') {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.alreadyClosed'),
    });
    return;
  }

  // Без группы обращение всё равно закрывается: карточку и тему обновить негде
  const result = await autoChangeStatus(supportDeskOf(ctx), user, 'CLIENT_RESOLVED');

  if (result.changed) {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.thanksClosed'),
    });

    // Notify in topic (only if user has a topic)
    if (user.topicId) {
      await notifyTopic(ctx, userId, user.topicId);
    }
  } else {
    await ctx.answerCallbackQuery({
      text: await getVisitorText(ctx.project.projectId, 'callbacks.closeError'),
    });
  }
}
