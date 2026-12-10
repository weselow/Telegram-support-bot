import type { Message } from 'grammy/types';
import type { MediaType, MessageMap, TicketStatus, User } from '../generated/prisma/client.js';

/**
 * Ответ сотрудника посетителю, не привязанный к месту, откуда сотрудник ответил.
 * Сейчас ответ приходит из темы Telegram; ответ из админки придёт без исходного
 * сообщения темы и без номера в теме, поэтому всё телеграмное здесь необязательно.
 */
export interface SupportReply {
  /** Текст или подпись к вложению, как их увидит посетитель; пустая строка — ни того ни другого */
  text: string;
  /** Вложение: file_id Telegram, по нему файл отдаёт /api/media/:fileId */
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  /** Длительность голосового сообщения, секунды */
  mediaDuration?: number | undefined;
  /**
   * Запись истории сообщения, на которое отвечает сотрудник.
   * Каждый канал берёт из неё свой номер: личка — dmMessageId, виджет — id.
   */
  replyTo?: MessageMap | undefined;
  /**
   * Исходное сообщение темы: личка повторяет его точь-в-точь (контакт, стикер, геопозиция).
   * Нет — канал отправляет по полям выше.
   */
  topicMessage?: Message | undefined;
}

/**
 * Почему канал не доставил ответ, не бросая исключения: bot_not_running — бот проекта
 * посетителя не запущен (нет связки, токен отозван).
 */
export type DeliveryFailureReason = 'bot_not_running';

/**
 * Итог доставки ответа. Не отправлено: без failure — нечего показать, с failure — отказ
 * по известной причине. Отправлено без своего номера (виджет; не на связи — тоже сюда,
 * ответ будет в истории) или с номером (личка — номер сообщения в личке, ядро дописывает
 * его в запись).
 */
export type DeliveryResult =
  | { delivered: false; failure?: DeliveryFailureReason }
  | { delivered: true; messageId?: number };

/**
 * Канал, через который посетитель пишет и получает ответы: личка Telegram, виджет на сайте.
 * Функции названы по событиям. Необязательную функцию канал не задаёт, если событию
 * у него нечего показать; вызывающий тогда канал пропускает.
 * Отказ доставки — исключение или исход с причиной (DeliveryResult.failure); посетитель
 * не на связи отказом не считается.
 */
export interface VisitorChannel {
  /**
   * Доставить ответ сотрудника. Запись истории уже создана ядром, канал в базу не пишет.
   * Возвращает итог доставки, см. DeliveryResult.
   */
  deliverReply(visitor: User, reply: SupportReply, record: MessageMap): Promise<DeliveryResult>;
  /** Исправить ранее доставленный ответ; record — его запись истории */
  editReply?(visitor: User, reply: SupportReply, record: MessageMap): Promise<void>;
  notifyStatusChanged?(visitor: User, status: TicketStatus): Promise<void>;
  /** Обращение закрыто автоматически; days — срок из задачи автозакрытия, как в теме */
  notifyAutoclosed?(visitor: User, days: number): Promise<void>;
  /** К обращению привязан аккаунт Telegram; accountName — @username или имя */
  notifyChannelLinked?(visitor: User, accountName: string): Promise<void>;
}
