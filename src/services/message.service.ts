import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import type { MessageMap } from '../generated/prisma/client.js';
import { deliverTelegramReply, editTelegramReply } from '../channels/telegram-visitor.js';
import type { SupportReply } from '../channels/types.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { logger } from '../utils/logger.js';
import { extractStoredContent } from '../utils/media.js';

interface TopicSendOptions {
  message_thread_id: number;
  caption?: string;
}

type TopicMessageSender = (
  api: Api,
  message: Message,
  groupId: number,
  topicId: number
) => Promise<Message | null>;

function buildTopicOptions(topicId: number, caption?: string): TopicSendOptions {
  const options: TopicSendOptions = { message_thread_id: topicId };
  if (caption) {
    options.caption = caption;
  }
  return options;
}

// Topic senders (user → support group)
const sendTextToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.text) return null;
  return api.sendMessage(groupId, msg.text, { message_thread_id: topicId });
};

const sendPhotoToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.photo || msg.photo.length === 0) return null;
  const photo = msg.photo[msg.photo.length - 1];
  if (!photo) {
    logger.warn({ messageId: msg.message_id }, 'Photo array empty unexpectedly');
    return null;
  }
  return api.sendPhoto(groupId, photo.file_id, buildTopicOptions(topicId, msg.caption));
};

const sendVideoToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.video) return null;
  return api.sendVideo(groupId, msg.video.file_id, buildTopicOptions(topicId, msg.caption));
};

const sendDocumentToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.document) return null;
  return api.sendDocument(groupId, msg.document.file_id, buildTopicOptions(topicId, msg.caption));
};

const sendVoiceToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.voice) return null;
  return api.sendVoice(groupId, msg.voice.file_id, { message_thread_id: topicId });
};

const sendAudioToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.audio) return null;
  return api.sendAudio(groupId, msg.audio.file_id, buildTopicOptions(topicId, msg.caption));
};

const sendVideoNoteToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.video_note) return null;
  return api.sendVideoNote(groupId, msg.video_note.file_id, { message_thread_id: topicId });
};

const sendStickerToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.sticker) return null;
  return api.sendSticker(groupId, msg.sticker.file_id, { message_thread_id: topicId });
};

const sendAnimationToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.animation) return null;
  return api.sendAnimation(groupId, msg.animation.file_id, buildTopicOptions(topicId, msg.caption));
};

const sendContactToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.contact) return null;
  return api.sendContact(groupId, msg.contact.phone_number, msg.contact.first_name, {
    message_thread_id: topicId,
  });
};

const sendLocationToTopic: TopicMessageSender = async (api, msg, groupId, topicId) => {
  if (!msg.location) return null;
  return api.sendLocation(groupId, msg.location.latitude, msg.location.longitude, {
    message_thread_id: topicId,
  });
};

const topicSenders: TopicMessageSender[] = [
  sendTextToTopic,
  sendPhotoToTopic,
  sendVideoToTopic,
  sendDocumentToTopic,
  sendVoiceToTopic,
  sendAudioToTopic,
  sendVideoNoteToTopic,
  sendStickerToTopic,
  sendAnimationToTopic,
  sendContactToTopic,
  sendLocationToTopic,
];

export async function mirrorUserMessage(
  api: Api,
  message: Message,
  userId: string,
  topicId: number,
  supportGroupId: number,
  options?: { channelPrefix?: 'TG' }
): Promise<number | null> {
  let sentMessage: Message | null = null;

  // Add [TG] prefix for text messages when user has both channels linked
  const messageWithPrefix = options?.channelPrefix === 'TG' && message.text
    ? { ...message, text: `[TG] ${message.text}` }
    : message;

  for (const sender of topicSenders) {
    sentMessage = await sender(api, messageWithPrefix, supportGroupId, topicId);
    if (sentMessage) break;
  }

  if (!sentMessage) {
    logger.warn({ messageId: message.message_id }, 'Unsupported message type, not mirrored');
    return null;
  }

  // В историю пишем исходный текст: приставка [TG] нужна только теме поддержки
  const content = extractStoredContent(message);
  await messageRepository.create({
    userId,
    dmMessageId: message.message_id,
    topicMessageId: sentMessage.message_id,
    direction: 'USER_TO_SUPPORT',
    channel: 'TELEGRAM',
    text: content.text,
    mediaFileId: content.mediaFileId,
    mediaType: content.mediaType,
    mediaDuration: content.mediaDuration,
  });

  return sentMessage.message_id;
}

/**
 * Сообщение темы как ответ каналу посетителя: текст, который увидит посетитель,
 * без заглушек вроде «[Изображение]».
 */
function buildSupportReply(message: Message): SupportReply {
  return {
    ...extractStoredContent(message),
    text: message.text ?? message.caption ?? '',
    topicMessage: message,
  };
}

/**
 * Переслать ответ поддержки в личные сообщения и записать его в историю.
 * Возвращает созданную запись — она же используется как единственная
 * запись сообщения для пользователя со связанными каналами.
 *
 * Временная обёртка над каналом лички: отправляет он. Параметр api не нужен —
 * обработчики передают ctx.api, а каналу бота передавать нельзя, он берёт его сам.
 */
export async function mirrorSupportMessage(
  _api: Api,
  message: Message,
  userId: string,
  userTgId: bigint
): Promise<MessageMap | null> {
  const visitor = { id: userId, tgUserId: userTgId };
  const result = await deliverTelegramReply(visitor, buildSupportReply(message));
  if (!result.delivered) {
    return null;
  }

  const content = extractStoredContent(message);
  return messageRepository.create({
    userId,
    dmMessageId: result.messageId,
    topicMessageId: message.message_id,
    direction: 'SUPPORT_TO_USER',
    channel: 'TELEGRAM',
    text: content.text,
    mediaFileId: content.mediaFileId,
    mediaType: content.mediaType,
    mediaDuration: content.mediaDuration,
  });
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

/**
 * Временная обёртка над каналом лички: находит запись истории и просит канал
 * исправить сообщение. Параметр api не нужен — как в mirrorSupportMessage.
 */
export async function editMirroredSupportMessage(
  _api: Api,
  editedMessage: Message,
  userId: string,
  userTgId: bigint
): Promise<boolean> {
  const mapping = await messageRepository.findByTopicMessageId(userId, editedMessage.message_id);
  if (!mapping?.dmMessageId) {
    logger.debug({ messageId: editedMessage.message_id, userId }, 'No mapping found for edited support message');
    return false;
  }

  const visitor = { id: userId, tgUserId: userTgId };
  return editTelegramReply(visitor, buildSupportReply(editedMessage), mapping);
}
