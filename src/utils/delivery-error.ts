import { GrammyError } from 'grammy';
import type { MessageChannel } from '../generated/prisma/client.js';

/** Предел длины причины отказа в истории: описание ошибки Telegram короче, но мусор бывает любым */
const DELIVERY_ERROR_MAX_LENGTH = 500;

/**
 * Куда сообщение не дошло. Канал посетителя (TELEGRAM — личка, WEB — виджет) — для ответа
 * сотрудника; TOPIC — тема поддержки — для сообщения посетителя; VISITOR — ответу некуда
 * идти: у посетителя не осталось ни одного канала.
 */
export type DeliveryPlace = MessageChannel | 'TOPIC' | 'VISITOR';

/**
 * Причина отказа без исключения:
 * - bot_not_running — бот проекта не запущен, личке посетителя не отправить (TELEGRAM);
 * - no_support_desk — у проекта нет стола поддержки: бот не запущен или группа не задана (TOPIC);
 * - no_topic — у обращения нет темы (TOPIC);
 * - no_channel — у посетителя нет ни одного канала (VISITOR);
 * - nothing_to_show — месту нечего показать: Telegram не отказывал (канал посетителя, TOPIC).
 */
export type DeliveryErrorCode =
  | 'bot_not_running'
  | 'no_support_desk'
  | 'no_topic'
  | 'no_channel'
  | 'nothing_to_show';

/**
 * Причина отказа без места: описание ошибки Telegram («Forbidden: bot was blocked by the
 * user»), текст исключения или код причины (DeliveryErrorCode).
 */
export function describeDeliveryError(error: unknown): string {
  let reason: string;
  if (error instanceof GrammyError) {
    reason = error.description;
  } else if (error instanceof Error) {
    reason = error.message;
  } else {
    reason = String(error);
  }

  return reason.slice(0, DELIVERY_ERROR_MAX_LENGTH);
}

/**
 * Одна причина в формате messages_map.delivery_error — «МЕСТО: причина», например
 * «TOPIC: Forbidden: bot was kicked» или «VISITOR: no_channel». Место — DeliveryPlace,
 * причина — describeDeliveryError: код DeliveryErrorCode или описание ошибки Telegram.
 * Читать причину по коду надёжно, описание Telegram — только для человека.
 */
export function formatDeliveryError(place: DeliveryPlace, error: unknown): string {
  return `${place}: ${describeDeliveryError(error)}`;
}

/** Причины нескольких мест в одну строку через «; »; null — отказов не было */
export function joinDeliveryErrors(reasons: string[]): string | null {
  return reasons.length > 0 ? reasons.join('; ') : null;
}
