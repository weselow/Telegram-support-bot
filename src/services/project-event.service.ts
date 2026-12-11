import { captureError } from '../config/sentry.js';
import { projectEventRepository } from '../db/repositories/project-event.repository.js';
import type { ProjectEventData } from '../db/repositories/project-event.repository.js';
import { logger } from '../utils/logger.js';

const MESSAGES = {
  TOKEN_REVOKED: 'Токен бота отозван. Подключите бота снова.',
  GROUP_ACCESS_LOST: 'Бот потерял доступ к группе поддержки. Проверьте права бота.',
  RATE_LIMITED: 'Telegram временно ограничил отправку сообщений.',
  DELIVERY_FAILED: 'Не удалось доставить сообщение. Проверьте подключение бота и группы.',
  WIDGET_FOREIGN_ORIGIN: 'Виджет открыт с домена, которого нет в настройках проекта.',
  TIMING_SETTINGS_CHANGED: 'Сроки обработки обращений изменены.',
  TIMING_SETTINGS_RESET: 'Сроки обработки обращений сброшены.',
  WIDGET_SETTINGS_CHANGED: 'Настройки виджета изменены.',
  BOT_CONNECTED: 'Бот подключён к проекту.',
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

function telegramErrorFields(error: unknown): { error_code?: number; description?: string } {
  if (typeof error !== 'object' || error === null) return {};
  const value = error as { error_code?: unknown; description?: unknown };
  return {
    ...(typeof value.error_code === 'number' ? { error_code: value.error_code } : {}),
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
  };
}

export async function recordTelegramFailure(projectId: number, error: unknown): Promise<void> {
  const { error_code: status, description = '' } = telegramErrorFields(error);
  logger.error({ error, projectId }, 'Telegram delivery failed');
  if (status === 403 && /blocked by the user/i.test(description)) return;
  if (status === 401 || status === 404) {
    await recordProjectEvent(projectId, { kind: 'BOT', code: 'TOKEN_REVOKED', severity: 'ERROR' });
  } else if (status === 403) {
    await recordProjectEvent(projectId, { kind: 'GROUP', code: 'GROUP_ACCESS_LOST', severity: 'ERROR' });
  } else if (status === 429) {
    await recordProjectEvent(projectId, { kind: 'DELIVERY', code: 'RATE_LIMITED', severity: 'WARNING' });
  } else {
    await recordProjectEvent(projectId, { kind: 'DELIVERY', code: 'DELIVERY_FAILED', severity: 'ERROR' });
  }
}
