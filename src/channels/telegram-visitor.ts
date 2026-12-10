import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Message, ReplyParameters } from 'grammy/types';
import { getProjectBot } from '../bot/bot-registry.js';
import { getVisitorText } from '../services/visitor-texts.service.js';
import { logger } from '../utils/logger.js';
import type { MessageMap, MediaType, User } from '../generated/prisma/client.js';
import type { DeliveryFailureReason, SupportReply, VisitorChannel } from './types.js';

/**
 * Личка Telegram. Отправляет посетителю ответы сотрудников и уведомления; в базу
 * не пишет — номер отправленного сообщения возвращает ядру. Пишет ботом проекта
 * посетителя из реестра ботов: посетитель знает только бота своего проекта. Бот
 * проекта не запущен — отказ без исключения: исход доставки с причиной или
 * предупреждение в журнале.
 */

/** Что личке нужно знать о посетителе: внутренний номер, проект и аккаунт Telegram */
type TelegramVisitor = Pick<User, 'id' | 'projectId' | 'tgUserId'>;

/** Итог доставки в личку: у отправленного сообщения всегда есть номер */
type TelegramDelivery =
  | { delivered: false; failure?: DeliveryFailureReason }
  | { delivered: true; messageId: number };

interface DmSendOptions {
  caption?: string;
  reply_markup?: InlineKeyboard;
  /** Ответ на сообщение посетителя в его личке */
  reply_parameters?: ReplyParameters;
}

type MediaSender = (
  api: Api,
  chatId: number,
  fileId: string,
  options: DmSendOptions
) => Promise<Message>;

/** Вложение, которое можно отправить в личку по file_id: вид, файл и подпись */
interface Attachment {
  mediaType: MediaType;
  fileId: string;
  caption: string;
}

/** Вложения, которые уходят с подписью и кнопкой «Спасибо, вопрос решён» */
const CAPTIONED_MEDIA_TYPES: MediaType[] = ['IMAGE', 'VIDEO', 'DOCUMENT', 'AUDIO', 'ANIMATION'];

/**
 * Как отправить в личку файл каждого вида вложения. Подпись и кнопку получают
 * не все, а ответом на сообщение посетителя может быть любое.
 */
const MEDIA_SENDERS: Record<MediaType, MediaSender> = {
  IMAGE: (api, chatId, fileId, options) => api.sendPhoto(chatId, fileId, options),
  VIDEO: (api, chatId, fileId, options) => api.sendVideo(chatId, fileId, options),
  DOCUMENT: (api, chatId, fileId, options) => api.sendDocument(chatId, fileId, options),
  AUDIO: (api, chatId, fileId, options) => api.sendAudio(chatId, fileId, options),
  ANIMATION: (api, chatId, fileId, options) => api.sendAnimation(chatId, fileId, options),
  VOICE: (api, chatId, fileId, options) => api.sendVoice(chatId, fileId, options),
  VIDEO_NOTE: (api, chatId, fileId, options) => api.sendVideoNote(chatId, fileId, options),
  STICKER: (api, chatId, fileId, options) => api.sendSticker(chatId, fileId, options),
};

/** Читает файл вложения одного вида из сообщения темы */
interface TopicReader {
  mediaType: MediaType;
  /** Файл вложения; undefined — вложение другого вида */
  readFileId(message: Message): string | undefined;
}

/** В прежнем порядке отправителей: какое вложение несёт сообщение темы */
const TOPIC_READERS: TopicReader[] = [
  { mediaType: 'IMAGE', readFileId: (message) => message.photo?.at(-1)?.file_id },
  { mediaType: 'VIDEO', readFileId: (message) => message.video?.file_id },
  { mediaType: 'DOCUMENT', readFileId: (message) => message.document?.file_id },
  { mediaType: 'VOICE', readFileId: (message) => message.voice?.file_id },
  { mediaType: 'AUDIO', readFileId: (message) => message.audio?.file_id },
  { mediaType: 'VIDEO_NOTE', readFileId: (message) => message.video_note?.file_id },
  { mediaType: 'STICKER', readFileId: (message) => message.sticker?.file_id },
  { mediaType: 'ANIMATION', readFileId: (message) => message.animation?.file_id },
];

function buildResolveKeyboard(userId: string): InlineKeyboard {
  return new InlineKeyboard().text('✅ Спасибо, вопрос решён', `resolve:${userId}`);
}

/** Личный чат посетителя — его аккаунт Telegram */
function dmChatId(visitor: TelegramVisitor): number {
  if (visitor.tgUserId === null) {
    throw new Error(`Visitor ${visitor.id} has no Telegram account`);
  }

  return Number(visitor.tgUserId);
}

/**
 * Бот проекта посетителя: им посетитель пишет и от него ждёт ответа. null — бот
 * не запущен (нет связки, токен отозван); тогда предупреждение в журнал с проектом.
 */
function visitorBotApi(visitor: TelegramVisitor, action: string): Api | null {
  const api = getProjectBot(visitor.projectId)?.api ?? null;
  if (api === null) {
    logger.warn(
      { projectId: visitor.projectId, userId: visitor.id, action },
      'Project bot is not running, nothing sent to the visitor DM'
    );
  }
  return api;
}

/**
 * Привязка ответа к сообщению посетителя: номер в личке берётся из записи, на которую
 * сотрудник ответил. Нет записи или в ней нет номера в личке (сообщение пришло из виджета) —
 * привязки нет, ответ уйдёт обычным сообщением.
 *
 * Параметр allow_sending_without_reply велит Telegram отправить ответ и без привязки,
 * если посетитель удалил своё сообщение: без него Telegram отказал бы с
 * «message to be replied not found».
 */
function replyParameters(reply: SupportReply): ReplyParameters | undefined {
  const dmMessageId = reply.replyTo?.dmMessageId;
  if (dmMessageId === null || dmMessageId === undefined) {
    return undefined;
  }

  return { message_id: dmMessageId, allow_sending_without_reply: true };
}

/** Те же опции с ответом на сообщение посетителя, если он есть */
function withReplyTo(options: DmSendOptions, replyTo: ReplyParameters | undefined): DmSendOptions {
  return replyTo ? { ...options, reply_parameters: replyTo } : options;
}

function sendTextToDm(
  api: Api,
  chatId: number,
  text: string,
  userId: string,
  replyTo: ReplyParameters | undefined
): Promise<Message> {
  return api.sendMessage(
    chatId,
    text,
    withReplyTo({ reply_markup: buildResolveKeyboard(userId) }, replyTo)
  );
}

function buildDmOptions(
  mediaType: MediaType,
  caption: string,
  userId: string,
  replyTo: ReplyParameters | undefined
): DmSendOptions {
  if (!CAPTIONED_MEDIA_TYPES.includes(mediaType)) {
    return withReplyTo({}, replyTo);
  }

  const options: DmSendOptions = withReplyTo(
    { reply_markup: buildResolveKeyboard(userId) },
    replyTo
  );
  if (caption) {
    options.caption = caption;
  }

  return options;
}

function sendAttachment(
  api: Api,
  chatId: number,
  attachment: Attachment,
  userId: string,
  replyTo: ReplyParameters | undefined
): Promise<Message> {
  return MEDIA_SENDERS[attachment.mediaType](
    api,
    chatId,
    attachment.fileId,
    buildDmOptions(attachment.mediaType, attachment.caption, userId, replyTo)
  );
}

function readAttachment(message: Message): Attachment | null {
  for (const reader of TOPIC_READERS) {
    const fileId = reader.readFileId(message);
    if (fileId) {
      return { mediaType: reader.mediaType, fileId, caption: message.caption ?? '' };
    }
  }

  return null;
}

/**
 * Повторяет сообщение темы в личке. Контакт и геопозицию можно отправить только
 * так: в нейтральном виде у них нет файла.
 */
async function sendTopicMessage(
  api: Api,
  chatId: number,
  message: Message,
  userId: string,
  replyTo: ReplyParameters | undefined
): Promise<Message | null> {
  if (message.text) {
    return sendTextToDm(api, chatId, message.text, userId, replyTo);
  }

  const attachment = readAttachment(message);
  if (attachment) {
    return sendAttachment(api, chatId, attachment, userId, replyTo);
  }

  if (message.contact) {
    return api.sendContact(
      chatId,
      message.contact.phone_number,
      message.contact.first_name,
      withReplyTo({}, replyTo)
    );
  }

  if (message.location) {
    return api.sendLocation(
      chatId,
      message.location.latitude,
      message.location.longitude,
      withReplyTo({}, replyTo)
    );
  }

  return null;
}

/** Отправляет ответ по тексту и вложению — когда ссылки на сообщение темы нет */
async function sendReplyContent(
  api: Api,
  chatId: number,
  reply: SupportReply,
  userId: string,
  replyTo: ReplyParameters | undefined
): Promise<Message | null> {
  if (reply.mediaFileId && reply.mediaType) {
    return sendAttachment(
      api,
      chatId,
      { mediaType: reply.mediaType, fileId: reply.mediaFileId, caption: reply.text },
      userId,
      replyTo
    );
  }

  if (reply.mediaFileId) {
    logger.warn(
      { userId, mediaFileId: reply.mediaFileId },
      'Attachment has no type, not delivered to user'
    );
  }

  if (reply.text) {
    return sendTextToDm(api, chatId, reply.text, userId, replyTo);
  }

  return null;
}

/**
 * Доставить ответ сотрудника в личку и вернуть итог. Ответ на конкретное сообщение
 * посетителя приходит в личку ответом на то же сообщение. Бот проекта не запущен —
 * не исключение, а отказ с причиной bot_not_running. Запись истории личке не нужна:
 * номер отправленного сообщения уходит ядру (services/reply.service.ts), оно дописывает его.
 */
export async function deliverTelegramReply(
  visitor: TelegramVisitor,
  reply: SupportReply
): Promise<TelegramDelivery> {
  const chatId = dmChatId(visitor);
  const api = visitorBotApi(visitor, 'deliverReply');
  if (api === null) {
    return { delivered: false, failure: 'bot_not_running' };
  }
  const userId = visitor.id;
  const replyTo = replyParameters(reply);

  const sent = reply.topicMessage
    ? await sendTopicMessage(api, chatId, reply.topicMessage, userId, replyTo)
    : await sendReplyContent(api, chatId, reply, userId, replyTo);

  if (!sent) {
    logger.warn(
      { userId, topicMessageId: reply.topicMessage?.message_id },
      'Unsupported message type, not mirrored to user'
    );
    return { delivered: false };
  }

  return { delivered: true, messageId: sent.message_id };
}

/** Telegram отвечает 400 «message is not modified», когда новое содержимое не отличается от старого */
function isNotModifiedError(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    error.description.includes('message is not modified')
  );
}

/**
 * Исправить ранее доставленный ответ в личке; true — исправлено. Ошибка Telegram
 * уходит вызывающему (обработчик правки пишет её в журнал и в Sentry); исключение —
 * «message is not modified»: сотрудник поменял только оформление, правка не нужна,
 * это не отказ. Бот проекта не запущен — false и предупреждение в журнале.
 *
 * Сообщение с вложением правится подписью, сообщение с текстом — текстом.
 * Записи до 29.12.2025 хранились без файла, поэтому вложение ищем и в новой
 * версии ответа, и в записи.
 */
export async function editTelegramReply(
  visitor: TelegramVisitor,
  reply: SupportReply,
  record: MessageMap
): Promise<boolean> {
  const chatId = dmChatId(visitor);
  const { dmMessageId, topicMessageId } = record;

  if (dmMessageId === null) {
    logger.debug({ userId: visitor.id, topicMessageId }, 'No message in the DM to edit');
    return false;
  }

  const api = visitorBotApi(visitor, 'editReply');
  if (api === null) {
    return false;
  }

  try {
    if (reply.mediaFileId ?? record.mediaFileId) {
      await api.editMessageCaption(chatId, dmMessageId, { caption: reply.text });
    } else if (reply.text) {
      await api.editMessageText(chatId, dmMessageId, reply.text);
    } else {
      logger.debug({ topicMessageId }, 'Edited support message has no editable content');
      return false;
    }
  } catch (error) {
    if (isNotModifiedError(error)) {
      logger.debug({ topicMessageId, dmMessageId }, 'DM message already has the edited content');
      return false;
    }
    throw error;
  }

  logger.info({ topicMessageId, dmMessageId }, 'Support message edit mirrored to DM');
  return true;
}

/**
 * days — срок, с которым поставлена задача автозакрытия: то же число, что видят
 * сотрудники в теме. Текст — из текстов проекта посетителя. Бот проекта не
 * запущен — предупреждение в журнале, без исключения.
 */
async function notifyTelegramAutoclosed(visitor: TelegramVisitor, days: number): Promise<void> {
  const chatId = dmChatId(visitor);
  const api = visitorBotApi(visitor, 'notifyAutoclosed');
  if (api === null) {
    return;
  }
  const text = await getVisitorText(visitor.projectId, 'autoclose.client', { days });
  await api.sendMessage(chatId, text);
}

export const telegramVisitor: VisitorChannel = {
  // Запись истории личке не нужна: в сообщении её номер не показывают
  deliverReply: deliverTelegramReply,
  editReply: async (visitor, reply, record) => {
    await editTelegramReply(visitor, reply, record);
  },
  notifyAutoclosed: notifyTelegramAutoclosed,
};
