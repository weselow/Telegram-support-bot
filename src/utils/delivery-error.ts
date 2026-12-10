import { GrammyError } from 'grammy';

/** Предел длины причины отказа в истории: описание ошибки Telegram короче, но мусор бывает любым */
const DELIVERY_ERROR_MAX_LENGTH = 500;

/**
 * Причина отказа доставки для отметки в истории (messages_map.delivery_error): описание
 * ошибки Telegram («Forbidden: bot was blocked by the user»), текст исключения или код
 * причины без исключения (bot_not_running).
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
