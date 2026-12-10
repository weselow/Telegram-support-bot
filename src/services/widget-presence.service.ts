import { getRedisClient } from '../config/redis-client.js';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';

/** Сколько хранится отметка «виджет был на сайте»: 30 дней */
const PRESENCE_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Отметка проекта обновляется не чаще раза в минуту */
const PRESENCE_WRITE_INTERVAL_SECONDS = 60;

/** Когда и на каком сайте виджет проекта загрузился в последний раз */
export interface WidgetPresence {
  /** Время в ISO 8601 */
  at: string;
  /** Сайт из Origin страницы: имя и порт, без протокола */
  host: string;
}

function presenceKey(projectId: number): string {
  return `widget:seen:${String(projectId)}`;
}

/** Метка «проект уже отмечен в эту минуту» */
function writeLockKey(projectId: number): string {
  return `widget:seen-lock:${String(projectId)}`;
}

/**
 * Отметить, что виджет проекта загрузился на сайте host (сигнал «я на связи»).
 * Не чаще раза в минуту на проект: остальные вызовы этой минуты ничего не
 * пишут — так поток посетителей большого сайта не идёт каждым запросом в Redis.
 * true — отметка записана. Сбой Redis — false и error в журнал: сигнал
 * вспомогательный, страницу посетителя он не ломает.
 */
export async function recordWidgetPresence(projectId: number, host: string): Promise<boolean> {
  try {
    const redis = getRedisClient();
    const lock = await redis.set(
      writeLockKey(projectId),
      '1',
      'EX',
      PRESENCE_WRITE_INTERVAL_SECONDS,
      'NX'
    );
    if (lock === null) {
      return false;
    }

    const presence: WidgetPresence = { at: new Date().toISOString(), host };
    await redis.set(presenceKey(projectId), JSON.stringify(presence), 'EX', PRESENCE_TTL_SECONDS);
    return true;
  } catch (error) {
    logger.error({ error, projectId }, 'Failed to record widget presence');
    captureError(error, { action: 'recordWidgetPresence', projectId });
    return false;
  }
}

/** Последняя отметка виджета проекта; null — за 30 дней виджет не загружался. Ошибка Redis пробрасывается */
export async function getWidgetPresence(projectId: number): Promise<WidgetPresence | null> {
  const data = await getRedisClient().get(presenceKey(projectId));
  return data ? (JSON.parse(data) as WidgetPresence) : null;
}
