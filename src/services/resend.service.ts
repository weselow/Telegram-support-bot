import type { MessageMap, User } from '../generated/prisma/client.js';
import { getSupportDesk } from '../bot/bot-registry.js';
import { getVisitorChannels } from '../channels/index.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import {
  formatDeliveryError,
  joinDeliveryErrors,
  type DeliveryErrorCode,
  type DeliveryPlace,
} from '../utils/delivery-error.js';
import { logger } from '../utils/logger.js';
import { restoreSendableContent, type StoredContent } from '../utils/media.js';
import { showToSupport } from './message.service.js';
import { openTopicForVisitor } from './topic.service.js';
import { deliverRecordedReply, hasNothingToShow } from './reply.service.js';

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

/** reason — причина в формате formatDeliveryError / joinDeliveryErrors */
function markFailed(record: MessageMap, reason: string | null): Promise<MessageMap> {
  return messageRepository.recordDelivery(record.id, {
    deliveryStatus: 'FAILED',
    deliveryError: reason,
  });
}

function markRefused(
  record: MessageMap,
  place: DeliveryPlace,
  code: DeliveryErrorCode
): Promise<MessageMap> {
  return markFailed(record, formatDeliveryError(place, code));
}

/**
 * Ответ сотрудника — снова во все каналы посетителя; отметку ставит сервис доставки ответа.
 * Всем каналам нечего показать — запись остаётся «не доставлено» с этой причиной: она уже
 * была отказом, а повтор её не исправил.
 */
async function resendReply(
  record: MessageMap,
  visitor: User,
  content: StoredContent
): Promise<MessageMap> {
  if (getVisitorChannels(visitor).length === 0) {
    return markRefused(record, 'VISITOR', 'no_channel');
  }

  const { stored, outcomes } = await deliverRecordedReply(visitor, content, record);
  if (hasNothingToShow(outcomes)) {
    return markFailed(
      record,
      joinDeliveryErrors(
        outcomes.map((outcome) => formatDeliveryError(outcome.channel, 'nothing_to_show'))
      )
    );
  }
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
    return markRefused(record, 'TOPIC', 'no_support_desk');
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
    const { visitor: currentVisitor, topicId } =
      visitor.topicId === null
        ? await openTopicForVisitor(desk, visitor)
        : { visitor, topicId: visitor.topicId };
    const shown = await showToSupport(desk, currentVisitor, topicId, {
      channel: record.channel,
      text: content.text,
      attachment,
    });
    if (!shown) {
      return await markRefused(record, 'TOPIC', 'nothing_to_show');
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
    return markFailed(record, formatDeliveryError('TOPIC', error));
  }
}

/**
 * Сообщение проекта и его посетитель, если сообщение можно повторить; иначе причина
 * пропуска. Сообщение чужого проекта — not_found, о его состоянии ничего не говорится.
 */
async function loadResendable(
  projectId: number,
  recordId: string
): Promise<{ record: MessageMap; visitor: User; content: StoredContent } | ResendSkipped> {
  const record = await messageRepository.findById(recordId);
  const visitor = record ? await userRepository.findById(record.userId) : null;
  if (!record || visitor?.projectId !== projectId) {
    return { status: 'skipped', reason: 'not_found' };
  }
  if (record.isInternal || record.deliveryStatus !== 'FAILED') {
    return { status: 'skipped', reason: 'not_failed' };
  }

  const content = restoreSendableContent(record);
  if (!content) {
    return { status: 'skipped', reason: 'not_restorable' };
  }
  return { record, visitor, content };
}

/**
 * Отправить снова одно сообщение с отметкой «не доставлено»: ответ сотрудника — посетителю,
 * сообщение посетителя — в тему. Исход записывается в ту же запись истории.
 * projectId — проект, от имени которого просят повтор: сообщение другого проекта не
 * отправляется (not_found). Исключение — только отказ базы; тогда отметка может остаться
 * «доставляется».
 */
export async function resendMessage(projectId: number, recordId: string): Promise<ResendResult> {
  const loaded = await loadResendable(projectId, recordId);
  if ('status' in loaded) {
    logger.info({ projectId, recordId, reason: loaded.reason }, 'Message resend skipped');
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
