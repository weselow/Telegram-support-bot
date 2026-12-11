import { requireSupportDesk, type BotContext } from '../context.js';
import { GrammyError } from 'grammy';
import type { Message } from 'grammy/types';
import type { SupportReply } from '../../channels/types.js';
import type { User } from '../../generated/prisma/client.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { findUserByTopicId } from '../../services/ticket.service.js';
import { deliverSupportReply, supportReplyFromTopic } from '../../services/reply.service.js';
import type {
  ChannelDeliveryFailure,
  ChannelDeliveryResult,
  ReplyDeliveryResult,
} from '../../services/reply.service.js';
import { autoChangeStatus } from '../../services/status.service.js';
import { cancelAllSlaTimers } from '../../services/sla.service.js';
import { extractStoredContent } from '../../utils/media.js';
import { messages, formatMessage } from '../../config/messages.js';
import { logger } from '../../utils/logger.js';
import { captureError, addBreadcrumb } from '../../config/sentry.js';

function isBotBlockedError(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 403 &&
    typeof error.description === 'string' &&
    error.description.includes('blocked by the user')
  );
}

/** Сообщение сотруднику в тему поддержки */
interface StaffNotice {
  text: string;
  /** Действие для журнала и Sentry, если сообщение в тему не ушло */
  action: string;
}

/** Написать сотруднику в тему; отказ отправки уходит в журнал и в Sentry, обработчик не падает */
async function replyInTopic(
  ctx: BotContext,
  topicId: number,
  userId: string,
  notice: StaffNotice
): Promise<void> {
  try {
    await ctx.reply(notice.text, { message_thread_id: topicId });
  } catch (notifyError) {
    captureError(notifyError, { topicId, userId, action: notice.action });
    logger.error({ error: notifyError, topicId }, 'Failed to send a note to the support topic');
  }
}

/** Почему канал не получил ответ — словами для сотрудника; подробности отказа в журнале */
function refusalReason(error: unknown): string {
  return isBotBlockedError(error)
    ? messages.support.botBlockedReason
    : messages.support.deliveryErrorReason;
}

/**
 * Строка отчёта сотруднику о доставке в один канал: что дошло, что нет и почему.
 * Каналу нечего показать (notSent) — это не отказ, строки нет.
 */
function describeChannelResult(outcome: ChannelDeliveryResult): string | null {
  const channel = messages.channelNames[outcome.channel];

  switch (outcome.status) {
    case 'delivered':
      return formatMessage(messages.support.channelDelivered, { channel });
    case 'failed':
      return formatMessage(messages.support.channelDeliveryFailed, {
        channel,
        reason: refusalReason(outcome.error),
      });
    case 'notSent':
      return null;
  }
}

/** Сообщение сотруднику: ответ дошёл не во все каналы — перечисляет, куда дошло и куда нет */
function buildPartialDeliveryMessage(outcomes: ChannelDeliveryResult[]): string {
  const report = outcomes
    .map(describeChannelResult)
    .filter((line): line is string => line !== null)
    .join('; ');

  return formatMessage(messages.support.partialDelivery, { report });
}

/** Отказы каналов из итога доставки, в порядке каналов */
function failedChannels(outcomes: ChannelDeliveryResult[]): ChannelDeliveryFailure[] {
  return outcomes.filter(
    (outcome): outcome is ChannelDeliveryFailure => outcome.status === 'failed'
  );
}

/**
 * Сообщить сотруднику, что ответ не дошёл ни в один канал. Среди отказов есть
 * «бот заблокирован» — показать его: сотруднику сразу понятно, в чём дело.
 */
async function notifyNothingDelivered(
  ctx: BotContext,
  topicId: number,
  userId: string,
  failures: ChannelDeliveryFailure[]
): Promise<void> {
  const botBlocked = failures.some((failure) => isBotBlockedError(failure.error));
  const notice: StaffNotice = botBlocked
    ? { text: messages.support.botBlocked, action: 'notifyBotBlocked' }
    : { text: messages.support.deliveryFailed, action: 'notifyDeliveryFailed' };

  await replyInTopic(ctx, topicId, userId, notice);
}

/**
 * Что делать после доставки. Ответ дошёл хотя бы в один канал — сотрудник ответил,
 * посетитель ответ получил: снять таймеры SLA, сменить статус, а о недошедших каналах
 * сообщить в тему. Не дошёл никуда, и каналы отказывали — как при отказе доставки:
 * предупредить сотрудника, таймеры и статус не трогать.
 */
async function handleDeliveryResult(
  ctx: BotContext,
  user: User,
  topicId: number,
  delivery: ReplyDeliveryResult
): Promise<void> {
  const failures = failedChannels(delivery.outcomes);

  if (delivery.record === null && failures.length > 0) {
    await notifyNothingDelivered(ctx, topicId, user.id, failures);
    return;
  }

  // Cancel SLA timers on support reply
  if (user.topicId) {
    await cancelAllSlaTimers(user.id, user.topicId);
  }

  // Auto change status: NEW → IN_PROGRESS
  await autoChangeStatus(requireSupportDesk(ctx), user, 'SUPPORT_REPLY');

  if (failures.length > 0) {
    await replyInTopic(ctx, topicId, user.id, {
      text: buildPartialDeliveryMessage(delivery.outcomes),
      action: 'notifyPartialDelivery',
    });
  }
}

/**
 * Номер сообщения темы, на которое сотрудник ответил ответом. В теме каждое сообщение
 * формально отвечает на первое сообщение темы — это не ответ. undefined — сотрудник
 * написал в тему, ни на что не отвечая.
 */
function answeredMessageId(message: Message): number | undefined {
  const answered = message.reply_to_message;
  if (!answered || answered.message_id === message.message_thread_id) {
    return undefined;
  }

  return answered.message_id;
}

/**
 * Ответ сотрудника в нейтральном виде: текст и вложение из сообщения темы и, когда сотрудник
 * ответил на конкретное сообщение, запись его истории — по ней каждый канал узнаёт своё
 * сообщение, к которому привязать ответ. Записи нет (сообщение удалено, пришло из другого
 * канала) — привязки нет, ответ уйдёт обычным сообщением.
 */
async function buildSupportReply(userId: string, message: Message): Promise<SupportReply> {
  const reply = supportReplyFromTopic(message);
  const answeredId = answeredMessageId(message);
  if (answeredId === undefined) {
    return reply;
  }

  const record = await messageRepository.findByTopicMessageId(userId, answeredId);
  return record ? { ...reply, replyTo: record } : reply;
}

/** Заметка для своих: посетителю не уходит */
export function isInternalNote(text: string): boolean {
  return text.startsWith('//') || text.startsWith('#internal');
}

/** Имя сотрудника для переписки в кабинете */
function staffName(from: NonNullable<Message['from']>): string {
  const full = [from.first_name, from.last_name].filter(Boolean).join(' ');
  if (full !== '') {
    return full;
  }
  return from.username ?? String(from.id);
}

/** Записать заметку в историю с отметкой isInternal; отказ базы — в журнал и Sentry, обработчик не падает */
async function saveInternalNote(
  userId: string,
  topicId: number,
  message: Message,
  from: NonNullable<Message['from']>
): Promise<void> {
  try {
    await messageRepository.createInternalNote({
      userId,
      topicMessageId: message.message_id,
      ...extractStoredContent(message),
      authorTgUserId: BigInt(from.id),
      authorName: staffName(from),
    });
  } catch (error) {
    captureError(error, { topicId, userId, action: 'saveInternalNote' });
    logger.error({ error, topicId, userId }, 'Failed to save internal note');
  }
}

export async function supportMessageHandler(ctx: BotContext): Promise<void> {
  if (!ctx.from || !ctx.message) {
    return;
  }

  // Ignore bot's own messages
  if (ctx.from.is_bot) {
    return;
  }

  // Get topic ID from message
  const topicId = ctx.message.message_thread_id;
  if (!topicId) {
    // Message in General topic or not in a topic - ignore
    return;
  }

  // Find user by topic ID
  const user = await findUserByTopicId(ctx.project.projectId, topicId);
  if (!user) {
    logger.warn({ topicId }, 'No user found for topic');
    return;
  }

  // Internal notes are kept for the admin panel but never forwarded to the user
  const text = ctx.message.text ?? ctx.message.caption ?? '';
  if (isInternalNote(text)) {
    await saveInternalNote(user.id, topicId, ctx.message, ctx.from);
    return;
  }

  addBreadcrumb('message', 'Support reply', 'info', { topicId, userId: user.id });

  try {
    const reply = await buildSupportReply(user.id, ctx.message);
    const delivery = await deliverSupportReply(user, reply);
    await handleDeliveryResult(ctx, user, topicId, delivery);
  } catch (error) {
    captureError(error, { topicId, userId: user.id, action: 'deliverSupportReply' });
    logger.error({ error, topicId, userId: user.id }, 'Failed to deliver support reply');
    await replyInTopic(ctx, topicId, user.id, {
      text: messages.support.deliveryFailed,
      action: 'notifyDeliveryFailed',
    });
  }
}
