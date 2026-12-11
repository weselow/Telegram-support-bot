import type { Message } from 'grammy/types';
import type { MediaType, MessageChannel, MessageMap, User } from '../generated/prisma/client.js';
import { captureError } from '../config/sentry.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import type { CreateWebMessageData } from '../db/repositories/message.repository.js';
import { formatDeliveryError } from '../utils/delivery-error.js';
import { logger } from '../utils/logger.js';
import { extractStoredContent } from '../utils/media.js';
import { cancelAutocloseTimer } from './autoclose.service.js';
import { showToSupport, type ShownMessage } from './message.service.js';
import { autoChangeStatus, reopenTicket } from './status.service.js';
import type { SupportDesk } from './support-desk.js';

/**
 * Приём сообщения посетителя — одна функция ядра для лички, знакомства в личке и виджета.
 * Особенности канала остаются у вызывающих: запрос телефона и тексты ошибок — в личке,
 * создание темы и вид для виджета — в web-chat.service.
 */

/** Вложение, которое уже лежит в Telegram */
export interface TelegramFile {
  fileId: string;
  mediaType: MediaType;
  /** Длительность голосового сообщения, секунды */
  duration?: number | undefined;
}

/** Файл, загруженный в виджет: в Telegram его ещё нет, отправляется содержимым */
export interface UploadedFile {
  content: Buffer;
  fileName: string;
  mediaType: 'IMAGE' | 'DOCUMENT';
}

/** Сообщение посетителя, не привязанное к каналу, откуда оно пришло */
export interface VisitorMessage {
  channel: MessageChannel;
  /** Текст или подпись к вложению, как их написал посетитель; пустая строка — ни того ни другого */
  text: string;
  attachment?: TelegramFile | UploadedFile | undefined;
  /** Запись истории сообщения, на которое отвечает посетитель */
  replyTo?: MessageMap | undefined;
  /**
   * Исходное сообщение лички: номер для записи истории, контакт и геопозиция
   * (у них нет файла) и заглушка истории вида «[Изображение]»
   */
  telegramMessage?: Message | undefined;
}

export interface AcceptResult {
  /** Запись истории; null — сообщение такого вида сотрудникам не показать */
  record: MessageMap | null;
  /** Обращение было закрыто и переоткрыто этим сообщением */
  reopened: boolean;
}

/**
 * Сообщение лички в нейтральном виде. Подпись считается текстом, только если есть вложение,
 * которое её понесёт: подпись у вложения неизвестного вида — по-прежнему «не поддерживается».
 */
export function visitorMessageFromTelegram(message: Message): VisitorMessage {
  const content = extractStoredContent(message);
  const visitorMessage: VisitorMessage = {
    channel: 'TELEGRAM',
    text: (content.mediaFileId ? message.caption : message.text) ?? '',
    telegramMessage: message,
  };

  if (content.mediaFileId && content.mediaType) {
    visitorMessage.attachment = {
      fileId: content.mediaFileId,
      mediaType: content.mediaType,
      duration: content.mediaDuration,
    };
  }

  return visitorMessage;
}

/** Вложение загружено в виджет и отправляется содержимым, а не по file_id */
function isUpload(attachment: VisitorMessage['attachment']): attachment is UploadedFile {
  return attachment !== undefined && 'content' in attachment;
}

/**
 * Текст истории. Сообщение лички — по исходному сообщению (заглушка для вложения без подписи).
 * Загруженный файл: картинка говорит сама за себя, документ — значок и имя.
 */
function buildRecordText(message: VisitorMessage): string {
  if (message.telegramMessage) {
    return extractStoredContent(message.telegramMessage).text;
  }

  const { attachment } = message;
  if (isUpload(attachment)) {
    return attachment.mediaType === 'IMAGE' ? '' : `📎 ${attachment.fileName}`;
  }

  return message.text;
}

/**
 * Записать сообщение в историю с исходом показа сотрудникам: показано — DELIVERED и номер
 * в теме, отказ — FAILED и причина (описание ошибки Telegram или код причины).
 * У сообщения лички есть номер в личке.
 * Загруженный файл, который не дошёл до Telegram, остаётся без file_id: повторить его нельзя.
 */
async function saveRecord(
  visitorId: string,
  message: VisitorMessage,
  shown: ShownMessage | { failure: unknown }
): Promise<MessageMap> {
  const { attachment } = message;
  // Файл из Telegram уже имеет file_id; загруженному его выдаёт Telegram при показе в теме
  const telegramFile = isUpload(attachment) ? undefined : attachment;
  const failed = 'failure' in shown;
  const data: CreateWebMessageData = {
    userId: visitorId,
    topicMessageId: failed ? undefined : shown.topicMessageId,
    direction: 'USER_TO_SUPPORT',
    channel: message.channel,
    text: buildRecordText(message),
    mediaFileId: (failed ? undefined : shown.mediaFileId) ?? telegramFile?.fileId,
    mediaType: attachment?.mediaType,
    mediaDuration: telegramFile?.duration,
    deliveryStatus: failed ? 'FAILED' : 'DELIVERED',
    deliveryError: failed ? formatDeliveryError('TOPIC', shown.failure) : null,
  };

  if (message.telegramMessage) {
    return messageRepository.create({ ...data, dmMessageId: message.telegramMessage.message_id });
  }

  return messageRepository.createWebMessage(data);
}

/**
 * Записать сообщение, которое сотрудникам не показали: в истории оно остаётся с отметкой
 * FAILED и причиной — владелец видит, что сообщение было. Так бывает при отказе показа
 * в готовой теме (showOrRecordFailure) и пока темы нет — стол поддержки недоступен
 * или тема не открылась (web-chat.service). topicId — тема, в которой отказал показ;
 * темы не было — он не передаётся.
 * Не бросает: не удалось и записать — журнал и Sentry, а посетитель всё равно получает
 * от вызывающего тот отказ, из-за которого сообщение не дошло.
 */
export async function recordUnshownVisitorMessage(
  visitorId: string,
  message: VisitorMessage,
  failure: unknown,
  topicId?: number
): Promise<void> {
  try {
    await saveRecord(visitorId, message, { failure });
  } catch (error) {
    const context = {
      action: 'recordVisitorMessageFailure',
      userId: visitorId,
      ...(topicId !== undefined && { topicId }),
    };
    logger.error({ error, ...context }, 'Failed to record undelivered visitor message');
    captureError(error, context);
  }
}

/**
 * Показать сообщение сотрудникам; отказ Telegram оставляет в истории запись с отметкой
 * FAILED и причиной — её можно отправить снова (resend.service), — и уходит вызывающему.
 */
async function showOrRecordFailure(
  desk: SupportDesk,
  visitor: User,
  topicId: number,
  message: VisitorMessage
): Promise<ShownMessage | null> {
  try {
    return await showToSupport(desk, visitor, topicId, message);
  } catch (failure) {
    await recordUnshownVisitorMessage(visitor.id, message, failure, topicId);
    throw failure;
  }
}

/**
 * Принять сообщение посетителя: переоткрыть закрытое обращение, показать сообщение
 * сотрудникам, записать в историю, снять таймер автозакрытия, если ждали клиента,
 * и сменить статус «ждём клиента» → «в работе».
 *
 * Отказ переоткрытия или показа оставляет в истории FAILED с причиной и уходит вызывающему.
 * Неподдерживаемый вид сообщения не записывается и статус не меняет.
 * Ошибки не глушатся: каждый вызывающий отвечает посетителю по-своему.
 * desk — стол поддержки проекта посетителя: там переоткрывается обращение и обновляется карточка.
 */
export async function acceptVisitorMessage(
  desk: SupportDesk,
  visitor: User,
  topicId: number,
  message: VisitorMessage
): Promise<AcceptResult> {
  let reopened: boolean;
  try {
    reopened = await reopenTicket(desk, visitor, topicId);
  } catch (failure) {
    await recordUnshownVisitorMessage(visitor.id, message, failure, topicId);
    throw failure;
  }

  const shown = await showOrRecordFailure(desk, visitor, topicId, message);
  if (!shown) {
    logger.warn(
      { userId: visitor.id, messageId: message.telegramMessage?.message_id },
      'Unsupported message type, not mirrored'
    );
    return { record: null, reopened };
  }

  const record = await saveRecord(visitor.id, message, shown);

  if (visitor.status === 'WAITING_CLIENT') {
    await cancelAutocloseTimer(visitor.id, topicId);
  }
  await autoChangeStatus(desk, visitor, 'CLIENT_REPLY');

  return { record, reopened };
}
