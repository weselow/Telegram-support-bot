import type { Message } from 'grammy/types';
import type { MediaType } from '../generated/prisma/client.js';
import { signMediaPath } from './media-url.js';

/**
 * Вложение сообщения: короткая подпись для истории и ссылка на файл Telegram,
 * чтобы веб-чат открывал вложение подписанным адресом /api/media/:fileId (media-url.ts).
 */
interface MediaContent {
  placeholder: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
}

export interface StoredContent {
  text: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
}

/** Заглушки истории для вложения без подписи — по виду вложения */
export const MEDIA_PLACEHOLDERS: Record<MediaType, string> = {
  IMAGE: '[Изображение]',
  VOICE: '[Голосовое сообщение]',
  VIDEO: '[Видео]',
  DOCUMENT: '[Документ]',
  AUDIO: '[Аудиозапись]',
  VIDEO_NOTE: '[Видеосообщение]',
  STICKER: '[Стикер]',
  ANIMATION: '[Анимация]',
};

/**
 * Заглушки контакта и геопозиции: файла у них нет, по записи истории их не повторить —
 * только по исходному сообщению Telegram
 */
const CONTACT_PLACEHOLDER = '[Контакт]';
const LOCATION_PLACEHOLDER = '[Геопозиция]';
export const TELEGRAM_ONLY_PLACEHOLDERS: readonly string[] = [
  CONTACT_PLACEHOLDER,
  LOCATION_PLACEHOLDER,
];

const mediaReaders: ((msg: Message) => MediaContent | null)[] = [
  (msg) => {
    const photo = msg.photo;
    const largest = photo && photo.length > 0 ? photo[photo.length - 1] : undefined;
    return largest
      ? { placeholder: MEDIA_PLACEHOLDERS.IMAGE, mediaFileId: largest.file_id, mediaType: 'IMAGE' }
      : null;
  },
  (msg) =>
    msg.voice
      ? {
          placeholder: MEDIA_PLACEHOLDERS.VOICE,
          mediaFileId: msg.voice.file_id,
          mediaType: 'VOICE',
          mediaDuration: msg.voice.duration,
        }
      : null,
  (msg) =>
    msg.video
      ? {
          placeholder: MEDIA_PLACEHOLDERS.VIDEO,
          mediaFileId: msg.video.file_id,
          mediaType: 'VIDEO',
        }
      : null,
  (msg) =>
    msg.document
      ? {
          placeholder: MEDIA_PLACEHOLDERS.DOCUMENT,
          mediaFileId: msg.document.file_id,
          mediaType: 'DOCUMENT',
        }
      : null,
  (msg) =>
    msg.audio
      ? {
          placeholder: MEDIA_PLACEHOLDERS.AUDIO,
          mediaFileId: msg.audio.file_id,
          mediaType: 'AUDIO',
        }
      : null,
  (msg) =>
    msg.video_note
      ? {
          placeholder: MEDIA_PLACEHOLDERS.VIDEO_NOTE,
          mediaFileId: msg.video_note.file_id,
          mediaType: 'VIDEO_NOTE',
        }
      : null,
  (msg) =>
    msg.sticker
      ? {
          placeholder: MEDIA_PLACEHOLDERS.STICKER,
          mediaFileId: msg.sticker.file_id,
          mediaType: 'STICKER',
        }
      : null,
  (msg) =>
    msg.animation
      ? {
          placeholder: MEDIA_PLACEHOLDERS.ANIMATION,
          mediaFileId: msg.animation.file_id,
          mediaType: 'ANIMATION',
        }
      : null,
  (msg) => (msg.contact ? { placeholder: CONTACT_PLACEHOLDER } : null),
  (msg) => (msg.location ? { placeholder: LOCATION_PLACEHOLDER } : null),
];

/**
 * Собрать то, что попадёт в историю: текст сообщения либо подпись вложения,
 * а если нет ни того ни другого — короткую заглушку по типу вложения.
 */
export function extractStoredContent(message: Message): StoredContent {
  let media: MediaContent | null = null;
  for (const read of mediaReaders) {
    media = read(message);
    if (media) break;
  }

  return {
    text: message.text ?? message.caption ?? media?.placeholder ?? '',
    mediaFileId: media?.mediaFileId,
    mediaType: media?.mediaType,
    mediaDuration: media?.mediaDuration,
  };
}

/** Что сохранено в записи истории о содержимом сообщения */
interface StoredMessage {
  text: string | null;
  mediaFileId: string | null;
  mediaType: MediaType | null;
  mediaDuration: number | null;
}

/**
 * Содержимое для повторной отправки по записи истории: текст без заглушки «[Изображение]»
 * и вложение по file_id. null — по записи сообщение не повторить: загруженный файл не дошёл
 * до Telegram (вид есть, file_id нет), контакт или геопозиция (есть только заглушка), пусто.
 */
export function restoreSendableContent(record: StoredMessage): StoredContent | null {
  const text = record.text ?? '';

  if (record.mediaType) {
    if (!record.mediaFileId) {
      return null;
    }
    return {
      text: text === MEDIA_PLACEHOLDERS[record.mediaType] ? '' : text,
      mediaFileId: record.mediaFileId,
      mediaType: record.mediaType,
      mediaDuration: record.mediaDuration ?? undefined,
    };
  }

  if (!text || record.mediaFileId || TELEGRAM_ONLY_PLACEHOLDERS.includes(text)) {
    return null;
  }
  return { text };
}

/**
 * Вложение в том виде, в каком его ждёт виджет: картинка рисуется тегом img,
 * голосовое — проигрывателем, всё остальное — ссылкой на файл.
 */
export interface MediaUrls {
  imageUrl?: string | undefined;
  voiceUrl?: string | undefined;
  fileUrl?: string | undefined;
  voiceDuration?: number | undefined;
}

interface StoredMedia {
  mediaFileId?: string | null | undefined;
  mediaType?: MediaType | null | undefined;
  mediaDuration?: number | null | undefined;
}

/**
 * Разложить сохранённое вложение по полям виджета. Адрес подписан для проекта
 * посетителя: без подписи /api/media файл не отдаёт.
 * Записи без типа сделаны до его появления в схеме — отдаём их ссылкой:
 * ссылка работает для любого файла, а тег img на документе даёт битую картинку.
 */
export function buildMediaUrls(media: StoredMedia, projectId: number): MediaUrls {
  if (!media.mediaFileId) {
    return {};
  }

  const url = signMediaPath(media.mediaFileId, projectId);

  if (media.mediaType === 'IMAGE') {
    return { imageUrl: url };
  }

  if (media.mediaType === 'VOICE') {
    return { voiceUrl: url, voiceDuration: media.mediaDuration ?? undefined };
  }

  return { fileUrl: url };
}
