import type { Message } from 'grammy/types';
import type { MessageMap, User } from '../generated/prisma/client.js';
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
 * и само сообщение темы необязательны.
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
 * Доставить ответ сотрудника во все каналы посетителя: сначала личка, потом виджет.
 *
 * Запись истории одна на ответ: создаётся до отправки, каждый канал получает её;
 * номер сообщения, который вернул канал (личка), дописывается в неё. Ни один канал
 * не отправил — запись удаляется и итог null.
 *
 * Отказ канала — исключение: следующие каналы не получают ответ (так было и до модулей
 * каналов, исправляет К7), исключение уходит вызывающему. Если до отказа ответ не
 * отправил ни один канал, запись тоже удаляется.
 */
export async function deliverSupportReply(
  visitor: User,
  reply: SupportReply
): Promise<MessageMap | null> {
  const channels = getVisitorChannels(visitor);
  if (channels.length === 0) {
    logger.warn({ userId: visitor.id }, 'Visitor has no channel, support reply not delivered');
    return null;
  }

  let record = await messageRepository.createWebMessage(buildRecordData(visitor.id, reply));
  let delivered = false;

  try {
    for (const channel of channels) {
      const result = await visitorChannels[channel].deliverReply(visitor, reply, record);
      if (!result.delivered) {
        continue;
      }

      delivered = true;
      if (result.messageId !== undefined) {
        record = await messageRepository.updateDmMessageId(record.id, result.messageId);
      }
    }
  } catch (error) {
    if (!delivered) {
      await discardRecord(record);
    }
    throw error;
  }

  if (!delivered) {
    await discardRecord(record);
    return null;
  }

  return record;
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
