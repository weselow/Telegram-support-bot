import { captureError } from '../config/sentry.js';
import { projectEventRepository } from '../db/repositories/project-event.repository.js';
import type { ProjectEventData } from '../db/repositories/project-event.repository.js';
import { logger } from '../utils/logger.js';
import {
  STATUS_EVENTS,
  isChatMissing,
  isGroupMigration,
  setConnectionStatus,
} from './connection-watch.service.js';

const MESSAGES = {
  TOKEN_REVOKED: 'Токен бота отозван. Подключите бота снова.',
  GROUP_ACCESS_LOST: 'Бот потерял доступ к группе поддержки. Проверьте права бота.',
  GROUP_ACCESS_RESTORED: 'Бот снова видит группу поддержки.',
  RATE_LIMITED: 'Telegram временно ограничил отправку сообщений.',
  DELIVERY_FAILED: 'Не удалось доставить сообщение. Проверьте подключение бота и группы.',
  WIDGET_FOREIGN_ORIGIN: 'Виджет открыт с домена, которого нет в настройках проекта.',
  TIMING_SETTINGS_CHANGED: 'Сроки обработки обращений изменены.',
  TIMING_SETTINGS_RESET: 'Сроки обработки обращений сброшены.',
  SITE_SETTINGS_CHANGED: 'Название или домены проекта изменены.',
  WIDGET_SETTINGS_CHANGED: 'Настройки виджета изменены.',
  BOT_CONNECTED: 'Бот подключён к проекту.',
  BOT_TOKEN_REPLACED: 'Токен бота заменён.',
} as const;

export type ProjectEventCode = keyof typeof MESSAGES;
export type ProjectEventInput = Omit<ProjectEventData, 'code' | 'message'> & { code: ProjectEventCode };

export async function recordProjectEvent(projectId: number, event: ProjectEventInput): Promise<void> {
  try {
    await projectEventRepository.record(projectId, { ...event, message: MESSAGES[event.code] });
  } catch (error) {
    logger.error({ error, projectId, code: event.code }, 'Failed to record project event');
    captureError(error, { action: 'record_project_event', projectId, code: event.code });
  }
}

function telegramErrorFields(error: unknown): { error_code?: number } {
  if (typeof error !== 'object' || error === null) return {};
  const value = error as { error_code?: unknown };
  return typeof value.error_code === 'number' ? { error_code: value.error_code } : {};
}

/**
 * Событие журнала по отказу Telegram. side — чья сторона отказала: 'group' — группа
 * поддержки и бот проекта, 'visitor' — личка посетителя. 403 со стороны посетителя
 * (заблокировал бота, аккаунт удалён, не писал первым) — дело посетителя, а не проекта:
 * события нет. Журнал ошибки пишет вызывающий.
 */
export async function recordTelegramFailure(
  projectId: number,
  error: unknown,
  side: 'visitor' | 'group'
): Promise<void> {
  if (isGroupMigration(error)) {
    logger.warn({ projectId }, 'Группа преобразована в супергруппу: требуется проверить привязку');
    return;
  }
  const { error_code: status } = telegramErrorFields(error);
  if (status === 403 && side === 'visitor') return;
  const lost = status === 403 || (side === 'group' && isChatMissing(error));
  if (status === 401 || status === 404) {
    await recordProjectEvent(projectId, STATUS_EVENTS.TOKEN_REVOKED);
    await setConnectionStatus(projectId, 'TOKEN_REVOKED', 'telegram_failure', { eventRecorded: true });
  } else if (lost) {
    await recordProjectEvent(projectId, STATUS_EVENTS.GROUP_LOST);
    await setConnectionStatus(projectId, 'GROUP_LOST', 'telegram_failure', { eventRecorded: true });
  } else if (status === 429) {
    await recordProjectEvent(projectId, { kind: 'DELIVERY', code: 'RATE_LIMITED', severity: 'WARNING' });
  } else {
    await recordProjectEvent(projectId, { kind: 'DELIVERY', code: 'DELIVERY_FAILED', severity: 'ERROR' });
  }
}
