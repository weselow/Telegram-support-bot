import type { Message } from 'grammy/types';
import type {
  MediaType,
  MessageChannel,
  MessageMap,
  User,
} from '../generated/prisma/client.js';
import { messageRepository } from '../db/repositories/message.repository.js';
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

/** Записать в историю показанное сотрудникам; у сообщения лички есть номер в личке */
async function saveRecord(
  visitorId: string,
  message: VisitorMessage,
  shown: ShownMessage
): Promise<MessageMap> {
  const { attachment } = message;
  // Файл из Telegram уже имеет file_id; загруженному его выдаёт Telegram при показе в теме
  const telegramFile = isUpload(attachment) ? undefined : attachment;
  const data = {
    userId: visitorId,
    topicMessageId: shown.topicMessageId,
    direction: 'USER_TO_SUPPORT' as const,
    channel: message.channel,
    text: buildRecordText(message),
    mediaFileId: shown.mediaFileId ?? telegramFile?.fileId,
    mediaType: attachment?.mediaType,
    mediaDuration: telegramFile?.duration,
  };

  if (message.telegramMessage) {
    return messageRepository.create({ ...data, dmMessageId: message.telegramMessage.message_id });
  }

  return messageRepository.createWebMessage(data);
}

/**
 * Принять сообщение посетителя: переоткрыть закрытое обращение, показать сообщение
 * сотрудникам, записать в историю, снять таймер автозакрытия, если ждали клиента,
 * и сменить статус «ждём клиента» → «в работе».
 *
 * Сообщение, которое сотрудникам не показать, не записывается и статус не меняет.
 * Ошибки не глушатся: каждый вызывающий отвечает посетителю по-своему.
 * desk — стол поддержки проекта посетителя: там переоткрывается обращение и обновляется карточка.
 */
export async function acceptVisitorMessage(
  desk: SupportDesk,
  visitor: User,
  topicId: number,
  message: VisitorMessage
): Promise<AcceptResult> {
  const reopened = await reopenTicket(desk, visitor, topicId);

  const shown = await showToSupport(desk, visitor, topicId, message);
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
