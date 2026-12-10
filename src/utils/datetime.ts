/**
 * Единое место, где время превращается в текст для людей.
 *
 * Сервер живёт в UTC (в контейнере переменная TZ не задана), а сотрудники
 * поддержки — в часовом поясе своего проекта. Поэтому зону вывода передаёт
 * вызывающий (настройка проекта, см. services/project-settings.service.ts) и
 * рядом со временем печатается смещение, чтобы в переписке не приходилось
 * угадывать, какое это время.
 */
const DISPLAY_LOCALE = 'ru-RU';

/**
 * Смещение берём у самой зоны на нужную дату, а не отдельной константой:
 * иначе при смене зоны подпись разъедется с реальным временем.
 * Intl отдаёт смещение в виде «GMT+04:00» — приводим к привычному «UTC+4»,
 * минуты оставляем только там, где они есть (например «UTC+5:30» для Индии).
 */
export function getTimezoneLabel(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  }).formatToParts(date);

  const offset = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset);

  if (!match) return 'UTC';

  const sign = match[1] ?? '+';
  const hours = String(Number(match[2] ?? '0'));
  const minutes = match[3] ?? '00';

  if (hours === '0' && minutes === '00') return 'UTC';

  return minutes === '00' ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${minutes}`;
}

/** Полная дата со временем и подписью зоны: «30.07.2026, 16:39:41 (UTC+4)». */
export function formatDateTime(date: Date, timeZone: string): string {
  const formatted = date.toLocaleString(DISPLAY_LOCALE, {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return `${formatted} (${getTimezoneLabel(date, timeZone)})`;
}

/**
 * Короткая дата без года, секунд и подписи зоны: «30.07, 16:39».
 * Используется в списках, где зона указана один раз в заголовке.
 */
export function formatDateShort(date: Date, timeZone: string): string {
  return date.toLocaleString(DISPLAY_LOCALE, {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
