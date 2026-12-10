/**
 * Тексты ошибок, которые сервисы бросают, а маршруты различают. Одна константа
 * на обе стороны: правка текста в одном месте не превратит ответ 403 или 503
 * в 500.
 */

/** Бот проекта не запущен — ссылку в Telegram не создать (ответ 503 BOT_UNAVAILABLE) */
export const PROJECT_BOT_NOT_RUNNING = 'Project bot is not running';

/** Сессия виджета принадлежит другому проекту (ответ 403 SESSION_PROJECT_MISMATCH) */
export const SESSION_OF_OTHER_PROJECT = 'Session belongs to another project';
