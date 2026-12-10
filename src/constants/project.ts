/**
 * Проект, к которому пока относятся все обращения: приложение работает с одним
 * проектом. Миграция 20261210080000_saas_accounts_projects переносит в него все
 * накопленные данные. Этап В заменит константу проектом, найденным по боту или
 * ключу виджета.
 */
export const DEFAULT_PROJECT_ID = 1;

/**
 * Сколько проектов может завести аккаунт, если владелец сервиса не задал ему
 * своё число (accounts.project_limit пусто). Защита от роботов, а не тариф.
 */
export const DEFAULT_PROJECT_LIMIT = 5;

/** Наибольшее своё число проектов, какое владелец сервиса может дать аккаунту */
export const PROJECT_LIMIT_MAX = 100;

/** Предел числа проектов аккаунта: своё число или общее по умолчанию */
export function projectLimitOf(account: { projectLimit: number | null }): number {
  return account.projectLimit ?? DEFAULT_PROJECT_LIMIT;
}

/**
 * Название магазина проекта №1 — подставляется в приветствие посетителя на место
 * {site}. Временно, до 9u9.5.8: пока приветствие берётся из config/messages.json,
 * а не из текстов проекта.
 */
export const DEFAULT_PROJECT_SITE_NAME = 'Dellshop.ru';
