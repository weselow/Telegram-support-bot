import type { Message } from 'grammy/types';
import type { MessageChannel, MessageMap, User } from '../generated/prisma/client.js';
import { getVisitorChannels, visitorChannels } from '../channels/index.js';
import type { SupportReply } from '../channels/index.js';
import { captureError } from '../config/sentry.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import type { CreateWebMessageData } from '../db/repositories/message.repository.js';
import { logger } from '../utils/logger.js';
import { extractStoredContent } from '../utils/media.js';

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
  };
}

/** Убрать запись ответа, который никто не получил: история не должна показывать недоставленное */
async function discardRecord(record: MessageMap): Promise<void> {
  try {
    await messageRepository.deleteById(record.id);
  } catch (error) {
    logger.error({ error, recordId: record.id }, 'Failed to discard undelivered reply record');
    captureError(error, {
      action: 'discardReplyRecord',
      recordId: record.id,
      userId: record.userId,
    });
  }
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
  /** Запись истории ответа; null — ответ не получил ни один канал */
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
 * Доставить ответ сотрудника во все каналы посетителя: сначала личка, потом виджет.
 *
 * Запись истории одна на ответ: создаётся до отправки, каждый канал получает её;
 * номер сообщения, который вернул канал (личка), дописывается в неё. Ни один канал
 * не отправил — запись удаляется, record в итоге null.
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

  let record = await messageRepository.createWebMessage(buildRecordData(visitor.id, reply));
  const outcomes: ChannelDeliveryResult[] = [];

  for (const channel of channels) {
    const outcome = await deliverToChannel(channel, visitor, reply, record);
    outcomes.push(outcome);
    if (outcome.status === 'delivered' && outcome.messageId !== undefined) {
      record = await messageRepository.updateDmMessageId(record.id, outcome.messageId);
    }
  }

  if (!outcomes.some((outcome) => outcome.status === 'delivered')) {
    await discardRecord(record);
    return { record: null, outcomes };
  }

  return { record, outcomes };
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
