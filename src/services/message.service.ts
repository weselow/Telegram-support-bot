import type { Api } from 'grammy';
import { InputFile } from 'grammy';
import type { Message } from 'grammy/types';
import type { MediaType, MessageChannel, MessageMap, User } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { logger } from '../utils/logger.js';
import type { TelegramFile, UploadedFile, VisitorMessage } from './visitor-message.service.js';

/**
 * Сторона сотрудников для сообщений посетителя: показать сообщение в теме поддержки
 * и исправить показанное, когда посетитель правит своё сообщение в личке.
 */

/** Что показано в теме: номер сообщения и file_id, который Telegram дал загруженному файлу */
export interface ShownMessage {
  topicMessageId: number;
  mediaFileId?: string | undefined;
}

interface TopicSendOptions {
  message_thread_id: number;
  caption?: string;
}

type TopicMediaSender = (
  api: Api,
  chatId: number,
  fileId: string,
  options: TopicSendOptions
) => Promise<Message>;

/** Вложения, которые уходят в тему с подписью; голосовое, кружок и стикер — без неё */
const CAPTIONED_MEDIA_TYPES: MediaType[] = ['IMAGE', 'VIDEO', 'DOCUMENT', 'AUDIO', 'ANIMATION'];

const TOPIC_MEDIA_SENDERS: Record<MediaType, TopicMediaSender> = {
  IMAGE: (api, chatId, fileId, options) => api.sendPhoto(chatId, fileId, options),
  VIDEO: (api, chatId, fileId, options) => api.sendVideo(chatId, fileId, options),
  DOCUMENT: (api, chatId, fileId, options) => api.sendDocument(chatId, fileId, options),
  AUDIO: (api, chatId, fileId, options) => api.sendAudio(chatId, fileId, options),
  ANIMATION: (api, chatId, fileId, options) => api.sendAnimation(chatId, fileId, options),
  VOICE: (api, chatId, fileId, options) => api.sendVoice(chatId, fileId, options),
  VIDEO_NOTE: (api, chatId, fileId, options) => api.sendVideoNote(chatId, fileId, options),
  STICKER: (api, chatId, fileId, options) => api.sendSticker(chatId, fileId, options),
};

/**
 * Как сотрудники видят, откуда пришло сообщение: [WEB] — всегда, [TG] — только когда
 * у посетителя есть и виджет. Подпись к вложению из лички приставку не получает.
 */
const CHANNEL_MARKS: Record<MessageChannel, { mark: string; always: boolean }> = {
  TELEGRAM: { mark: '[TG]', always: false },
  WEB: { mark: '[WEB]', always: true },
};

type MarkedVisitor = Pick<User, 'webSessionId'>;

function supportGroupId(): number {
  return Number(env.SUPPORT_GROUP_ID);
}

function markText(visitor: MarkedVisitor, channel: MessageChannel, text: string): string {
  const { mark, always } = CHANNEL_MARKS[channel];
  return always || visitor.webSessionId ? `${mark} ${text}` : text;
}

function sendTextToTopic(
  api: Api,
  topicId: number,
  text: string,
  replyTo: MessageMap | undefined
): Promise<Message> {
  const options: { message_thread_id: number; reply_to_message_id?: number } = {
    message_thread_id: topicId,
  };
  if (replyTo?.topicMessageId) {
    options.reply_to_message_id = replyTo.topicMessageId;
  }

  return api.sendMessage(supportGroupId(), text, options);
}

function sendMediaToTopic(
  api: Api,
  topicId: number,
  file: TelegramFile,
  caption: string
): Promise<Message> {
  const options: TopicSendOptions = { message_thread_id: topicId };
  if (caption && CAPTIONED_MEDIA_TYPES.includes(file.mediaType)) {
    options.caption = caption;
  }

  return TOPIC_MEDIA_SENDERS[file.mediaType](api, supportGroupId(), file.fileId, options);
}

/** Контакт и геопозицию можно показать только по исходному сообщению лички: файла у них нет */
async function sendTelegramOnlyToTopic(
  api: Api,
  topicId: number,
  message: Message | undefined
): Promise<Message | null> {
  const options = { message_thread_id: topicId };

  if (message?.contact) {
    const { phone_number: phone, first_name: firstName } = message.contact;
    return api.sendContact(supportGroupId(), phone, firstName, options);
  }

  if (message?.location) {
    const { latitude, longitude } = message.location;
    return api.sendLocation(supportGroupId(), latitude, longitude, options);
  }

  return null;
}

/** Загрузить файл из виджета в тему: картинку — фото, остальное — документом */
async function uploadToTopic(
  api: Api,
  topicId: number,
  file: UploadedFile,
  caption: string
): Promise<ShownMessage> {
  const inputFile = new InputFile(file.content, file.fileName);
  const options = { message_thread_id: topicId, caption };

  if (file.mediaType === 'IMAGE') {
    const sent = await api.sendPhoto(supportGroupId(), inputFile, options);
    // Telegram хранит фото в нескольких размерах, берём самый крупный
    return { topicMessageId: sent.message_id, mediaFileId: sent.photo.at(-1)?.file_id ?? '' };
  }

  const sent = await api.sendDocument(supportGroupId(), inputFile, options);
  return { topicMessageId: sent.message_id, mediaFileId: sent.document.file_id };
}

/**
 * Показать сообщение посетителя сотрудникам — единственное место, откуда сообщение
 * посетителя уходит в тему поддержки. null — сообщение такого вида не показать.
 */
export async function showToSupport(
  api: Api,
  visitor: MarkedVisitor,
  topicId: number,
  message: VisitorMessage
): Promise<ShownMessage | null> {
  const { attachment, channel, text } = message;

  // Файл из виджета отправляется содержимым: в Telegram его ещё нет
  if (attachment && 'content' in attachment) {
    const caption = markText(visitor, channel, `📎 ${attachment.fileName}`);
    return uploadToTopic(api, topicId, attachment, caption);
  }

  let sent: Message | null;
  if (attachment) {
    sent = await sendMediaToTopic(api, topicId, attachment, text);
  } else if (text) {
    sent = await sendTextToTopic(api, topicId, markText(visitor, channel, text), message.replyTo);
  } else {
    sent = await sendTelegramOnlyToTopic(api, topicId, message.telegramMessage);
  }

  return sent ? { topicMessageId: sent.message_id } : null;
}

export async function editMirroredUserMessage(
  api: Api,
  editedMessage: Message,
  userId: string,
  supportGroupId: number
): Promise<boolean> {
  const mapping = await messageRepository.findByDmMessageId(userId, editedMessage.message_id);
  if (!mapping?.topicMessageId) {
    logger.debug({ messageId: editedMessage.message_id, userId }, 'No mapping found for edited message');
    return false;
  }

  try {
    if (editedMessage.text) {
      await api.editMessageText(supportGroupId, mapping.topicMessageId, editedMessage.text);
    } else if (editedMessage.caption !== undefined) {
      await api.editMessageCaption(supportGroupId, mapping.topicMessageId, {
        caption: editedMessage.caption,
      });
    } else {
      logger.debug({ messageId: editedMessage.message_id }, 'Edited message has no editable content');
      return false;
    }

    logger.info(
      { dmMessageId: editedMessage.message_id, topicMessageId: mapping.topicMessageId },
      'User message edit mirrored to topic'
    );
    return true;
  } catch (error) {
    logger.error({ error, messageId: editedMessage.message_id }, 'Failed to edit mirrored message in topic');
    return false;
  }
}
