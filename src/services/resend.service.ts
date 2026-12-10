import type { MessageMap, User } from '../generated/prisma/client.js';
import { getSupportDesk } from '../bot/bot-registry.js';
import { getVisitorChannels } from '../channels/index.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { describeDeliveryError } from '../utils/delivery-error.js';
import { logger } from '../utils/logger.js';
import { restoreSendableContent, type StoredContent } from '../utils/media.js';
import { showToSupport } from './message.service.js';
import { deliverRecordedReply } from './reply.service.js';

/**
 * Повторная отправка одного недоставленного сообщения — общее место для кнопки в переписке
 * (админка) и для повтора после восстановления связи проекта. Без дублей: сообщение
 * берётся на отправку одним запросом «не доставлено» → «доставляется»
 * (messageRepository.claimForResend), второй одновременный повтор получает skipped.
 */

/**
 * Итог повтора. delivered / failed — отправка была, record — запись с новой отметкой
 * (у failed — с причиной). skipped — отправки не было: not_found — записи нет;
 * not_failed — сообщение не помечено «не доставлено» (уже доставлено, отправляется сейчас,
 * заметка для своих); not_restorable — по записи его не повторить (см. restoreSendableContent).
 */
export type ResendResult = { status: 'delivered' | 'failed'; record: MessageMap } | ResendSkipped;

interface ResendSkipped {
  status: 'skipped';
  reason: 'not_found' | 'not_failed' | 'not_restorable';
}

function markFailed(record: MessageMap, reason: string): Promise<MessageMap> {
  return messageRepository.recordDelivery(record.id, {
    deliveryStatus: 'FAILED',
    deliveryError: reason,
  });
}

/** Ответ сотрудника — снова во все каналы посетителя; отметку ставит сервис доставки ответа */
async function resendReply(
  record: MessageMap,
  visitor: User,
  content: StoredContent
): Promise<MessageMap> {
  if (getVisitorChannels(visitor).length === 0) {
    return markFailed(record, 'no_channel');
  }

  const { stored } = await deliverRecordedReply(visitor, content, record);
  return stored;
}

/**
 * Сообщение посетителя — снова в тему поддержки. Обращение не переоткрывается и статус
 * не меняется: это повтор показа, а не новое сообщение посетителя.
 */
async function resendVisitorMessage(
  record: MessageMap,
  visitor: User,
  content: StoredContent
): Promise<MessageMap> {
  const desk = getSupportDesk(visitor.projectId);
  if (!desk) {
    return markFailed(record, 'bot_not_running');
  }
  if (visitor.topicId === null) {
    return markFailed(record, 'no_topic');
  }

  const attachment =
    content.mediaFileId && content.mediaType
      ? {
          fileId: content.mediaFileId,
          mediaType: content.mediaType,
          duration: content.mediaDuration,
        }
      : undefined;

  try {
    const shown = await showToSupport(desk, visitor, visitor.topicId, {
      channel: record.channel,
      text: content.text,
      attachment,
    });
    if (!shown) {
      return await markFailed(record, 'nothing_to_show');
    }
    return await messageRepository.recordDelivery(record.id, {
      deliveryStatus: 'DELIVERED',
      deliveryError: null,
      topicMessageId: shown.topicMessageId,
    });
  } catch (error) {
    logger.warn(
      { error, recordId: record.id, userId: visitor.id },
      'Resend to support topic failed'
    );
    return markFailed(record, describeDeliveryError(error));
  }
}

/** Сообщение и его посетитель, если сообщение можно повторить; иначе причина пропуска */
async function loadResendable(
  recordId: string
): Promise<{ record: MessageMap; visitor: User; content: StoredContent } | ResendSkipped> {
  const record = await messageRepository.findById(recordId);
  if (!record) {
    return { status: 'skipped', reason: 'not_found' };
  }
  if (record.isInternal || record.deliveryStatus !== 'FAILED') {
    return { status: 'skipped', reason: 'not_failed' };
  }

  const content = restoreSendableContent(record);
  if (!content) {
    return { status: 'skipped', reason: 'not_restorable' };
  }

  const visitor = await userRepository.findById(record.userId);
  if (!visitor) {
    return { status: 'skipped', reason: 'not_found' };
  }
  return { record, visitor, content };
}

/**
 * Отправить снова одно сообщение с отметкой «не доставлено»: ответ сотрудника — посетителю,
 * сообщение посетителя — в тему. Исход записывается в ту же запись истории.
 * Исключение — только отказ базы; тогда отметка может остаться «доставляется».
 */
export async function resendMessage(recordId: string): Promise<ResendResult> {
  const loaded = await loadResendable(recordId);
  if ('status' in loaded) {
    logger.info({ recordId, reason: loaded.reason }, 'Message resend skipped');
    return loaded;
  }

  const { record, visitor, content } = loaded;
  if (!(await messageRepository.claimForResend(record.id))) {
    logger.info({ recordId, reason: 'not_failed' }, 'Message resend skipped');
    return { status: 'skipped', reason: 'not_failed' };
  }

  const updated =
    record.direction === 'SUPPORT_TO_USER'
      ? await resendReply(record, visitor, content)
      : await resendVisitorMessage(record, visitor, content);

  const status = updated.deliveryStatus === 'DELIVERED' ? 'delivered' : 'failed';
  logger.info(
    { recordId, direction: record.direction, status, deliveryError: updated.deliveryError },
    'Message resent'
  );
  return { status, record: updated };
}
