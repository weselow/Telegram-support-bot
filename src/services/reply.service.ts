import type { Message } from 'grammy/types';
import type { MessageChannel, MessageMap, User } from '../generated/prisma/client.js';
import { getVisitorChannels, visitorChannels } from '../channels/index.js';
import type { SupportReply } from '../channels/index.js';
import { captureError } from '../config/sentry.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import type { CreateWebMessageData } from '../db/repositories/message.repository.js';
import { formatDeliveryError, joinDeliveryErrors } from '../utils/delivery-error.js';
import { logger } from '../utils/logger.js';
import { extractStoredContent } from '../utils/media.js';
import { recordTelegramFailure } from './project-event.service.js';

/**
 * Ответ сотрудника посетителю: доставка во все каналы посетителя и правка доставленного.
 * Каналы сервис берёт из словаря модулей и зовёт одинаково, канал посетителя не проверяет.
 * Ответ из темы и будущий ответ из админки входят сюда одинаково: номер сообщения темы
 * и само сообщение темы необязательны. Итог доставки — исход по каждому каналу.
 */

/** Сообщение темы как ответ посетителю: текст, который он увидит, без заглушек вроде «[Изображение]» */
export function supportReplyFromTopic(message: Message): SupportReply {
  return {
    ...extractStoredContent(message),
    text: message.text ?? message.caption ?? '',
    topicMessage: message,
  };
}

/**
 * Что пишется в историю. Текст истории для вложения без подписи — заглушка вида «[Изображение]»,
 * её можно взять только из сообщения темы. Канал записи — TELEGRAM: сотрудник ответил из темы.
 */
function buildRecordData(visitorId: string, reply: SupportReply): CreateWebMessageData {
  return {
    userId: visitorId,
    topicMessageId: reply.topicMessage?.message_id,
    direction: 'SUPPORT_TO_USER',
    channel: 'TELEGRAM',
    text: reply.topicMessage ? extractStoredContent(reply.topicMessage).text : reply.text,
    mediaFileId: reply.mediaFileId,
    mediaType: reply.mediaType,
    mediaDuration: reply.mediaDuration,
    deliveryStatus: 'PENDING',
    deliveryStartedAt: new Date(),
  };
}

/**
 * Отказ канала: ответ в него не доставлен. error — исключение канала или причина
 * отказа без исключения (DeliveryFailureReason)
 */
export interface ChannelDeliveryFailure {
  channel: MessageChannel;
  status: 'failed';
  error: unknown;
}

/**
 * Исход доставки ответа в один канал посетителя. delivered — канал отправил ответ
 * (личка возвращает номер сообщения); notSent — каналу нечего показать, это не отказ;
 * failed — канал отказал.
 */
export type ChannelDeliveryResult =
  | { channel: MessageChannel; status: 'delivered'; messageId?: number | undefined }
  | { channel: MessageChannel; status: 'notSent' }
  | ChannelDeliveryFailure;

/** Итог доставки ответа: запись истории и исход по каждому каналу посетителя */
export interface ReplyDeliveryResult {
  /**
   * Запись истории доставленного ответа; null — ответ не получил ни один канал (запись
   * осталась в истории с отметкой FAILED и причиной) или каналов нет
   */
  record: MessageMap | null;
  /** В порядке каналов посетителя: сначала личка, потом виджет */
  outcomes: ChannelDeliveryResult[];
}

/**
 * Доставить ответ в один канал. Отказ канала не прерывает остальные: он уходит
 * в журнал и в Sentry и возвращается исходом failed.
 */
async function deliverToChannel(
  channel: MessageChannel,
  visitor: User,
  reply: SupportReply,
  record: MessageMap
): Promise<ChannelDeliveryResult> {
  try {
    const result = await visitorChannels[channel].deliverReply(visitor, reply, record);
    if (result.delivered) {
      return { channel, status: 'delivered', messageId: result.messageId };
    }
    // Отказ по известной причине канал уже записал в журнал; в Sentry не идёт: это
    // состояние проекта (бот не запущен), а не поломка
    if (result.failure) {
      return { channel, status: 'failed', error: result.failure };
    }
    return { channel, status: 'notSent' };
  } catch (error) {
    const context = {
      action: 'deliverReply',
      userId: visitor.id,
      channel,
      topicId: visitor.topicId,
    };
    captureError(error, context);
    logger.error({ error, ...context }, 'Failed to deliver support reply to visitor channel');
    return { channel, status: 'failed', error };
  }
}

/**
 * Причина отказа для отметки (формат — formatDeliveryError): по каждому каналу, который
 * ответ не получил. Ответ где-то доставлен — только отказавшие каналы; нигде — и те, кому
 * нечего было показать.
 */
function describeFailedChannels(
  outcomes: ChannelDeliveryResult[],
  delivered: boolean
): string | null {
  const reasons = outcomes.flatMap((outcome) => {
    if (outcome.status === 'failed') {
      return [formatDeliveryError(outcome.channel, outcome.error)];
    }
    if (outcome.status === 'notSent' && !delivered) {
      return [formatDeliveryError(outcome.channel, 'nothing_to_show')];
    }
    return [];
  });

  return joinDeliveryErrors(reasons);
}

/**
 * Записать исход доставки ответа — единственное место, где ставится отметка доставки
 * ответа: DELIVERED, если ответ дошёл хотя бы в один канал, иначе FAILED; причина — по
 * отказавшим каналам. Отказ базы здесь ответ не отменяет (он уже у посетителя): журнал,
 * Sentry и запись как была.
 */
async function recordReplyOutcome(
  record: MessageMap,
  outcomes: ChannelDeliveryResult[],
  delivered: boolean
): Promise<MessageMap> {
  try {
    return await messageRepository.recordDelivery(record.id, {
      deliveryStatus: delivered ? 'DELIVERED' : 'FAILED',
      deliveryError: describeFailedChannels(outcomes, delivered),
    });
  } catch (error) {
    const context = { action: 'recordReplyDelivery', recordId: record.id, userId: record.userId };
    logger.error({ error, ...context }, 'Failed to record support reply delivery outcome');
    captureError(error, context);
    return record;
  }
}

/** Итог отправки по готовой записи: запись с отметкой исхода и исход по каждому каналу */
export interface RecordedReplyDelivery {
  stored: MessageMap;
  outcomes: ChannelDeliveryResult[];
}

/**
 * Ни один канал не доставил и ни один не отказал: всем нечего показать (опрос, кубик).
 * Это не отказ — отметку «не доставлено» такой ответ не получает.
 */
export function hasNothingToShow(outcomes: ChannelDeliveryResult[]): boolean {
  return outcomes.length > 0 && outcomes.every((outcome) => outcome.status === 'notSent');
}

/**
 * Отправить ответ по уже созданной записи истории во все каналы посетителя и записать
 * исход. Зовут доставка нового ответа и повторная отправка (resend.service). Всем каналам
 * нечего показать (hasNothingToShow) — исход не записывается, запись возвращается как была:
 * что с ней делать, решает вызывающий.
 */
export async function deliverRecordedReply(
  visitor: User,
  reply: SupportReply,
  created: MessageMap
): Promise<RecordedReplyDelivery> {
  let record = created;
  const outcomes: ChannelDeliveryResult[] = [];

  for (const channel of getVisitorChannels(visitor)) {
    const outcome = await deliverToChannel(channel, visitor, reply, record);
    outcomes.push(outcome);
    if (outcome.status === 'failed') {
      await recordTelegramFailure(visitor.projectId, outcome.error, 'visitor');
    }
    if (outcome.status === 'delivered' && outcome.messageId !== undefined) {
      record = await messageRepository.updateDmMessageId(record.id, outcome.messageId);
    }
  }

  if (hasNothingToShow(outcomes)) {
    return { stored: record, outcomes };
  }
  const delivered = outcomes.some((outcome) => outcome.status === 'delivered');
  return { stored: await recordReplyOutcome(record, outcomes, delivered), outcomes };
}

/**
 * Доставить ответ сотрудника во все каналы посетителя: сначала личка, потом виджет.
 *
 * Запись истории одна на ответ: создаётся до отправки с отметкой PENDING, каждый канал
 * получает её; номер сообщения, который вернул канал (личка), дописывается в неё. После
 * отправки — отметка DELIVERED или FAILED с причиной; недоставленный ответ остаётся в
 * истории, его можно отправить снова (resend.service), а record в итоге null. Ответ, который
 * нечего показать ни в одном канале, — не отказ: запись удаляется, record null.
 *
 * Каждый канал получает ответ независимо: отказ одного не мешает остальным и
 * возвращается исходом failed, а не исключением. Исключением заканчивается только
 * отказ базы — создать запись или дописать номер лички.
 */
export async function deliverSupportReply(
  visitor: User,
  reply: SupportReply
): Promise<ReplyDeliveryResult> {
  const channels = getVisitorChannels(visitor);
  if (channels.length === 0) {
    logger.warn({ userId: visitor.id }, 'Visitor has no channel, support reply not delivered');
    return { record: null, outcomes: [] };
  }

  const created = await messageRepository.createWebMessage(buildRecordData(visitor.id, reply));
  const { stored, outcomes } = await deliverRecordedReply(visitor, reply, created);
  if (hasNothingToShow(outcomes)) {
    // Не отказ и не ответ, который можно повторить: запись в истории не нужна
    await messageRepository.deleteById(created.id);
    logger.warn({ userId: visitor.id }, 'Support reply has nothing to show, not delivered');
    return { record: null, outcomes };
  }
  const delivered = outcomes.some((outcome) => outcome.status === 'delivered');
  return { record: delivered ? stored : null, outcomes };
}

/**
 * Исправить доставленный ответ во всех каналах посетителя, которые показывают правки
 * (сейчас только личка). record — запись истории этого ответа. Отказ канала — исключение.
 */
export async function editSupportReply(
  visitor: User,
  reply: SupportReply,
  record: MessageMap
): Promise<void> {
  for (const channel of getVisitorChannels(visitor)) {
    await visitorChannels[channel].editReply?.(visitor, reply, record);
  }
}
