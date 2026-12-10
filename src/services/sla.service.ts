import { scheduleSlaJob, cancelSlaJob } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';
import { slaDelays } from '../config/settings.js';
import { getSettingsForUserOrDefaults } from './project-settings.service.js';

export async function startSlaTimers(userId: string, topicId: number): Promise<boolean> {
  logger.info({ userId, topicId }, 'Starting SLA timers');

  try {
    // Сроки проекта берутся сейчас, в момент постановки: смена настроек проекта
    // не двигает задачи, уже стоящие в очереди. Сбой чтения настроек — сроки по умолчанию,
    // напоминание не теряется
    const timings = slaDelays(await getSettingsForUserOrDefaults(userId, 'startSlaTimers'));
    await Promise.all([
      scheduleSlaJob({ userId, topicId, level: 'first' }, timings.firstMs),
      scheduleSlaJob({ userId, topicId, level: 'second' }, timings.secondMs),
      scheduleSlaJob({ userId, topicId, level: 'escalation' }, timings.escalationMs),
    ]);
    logger.debug({ userId, topicId }, 'SLA timers scheduled');
    return true;
  } catch (error) {
    logger.error({ error, userId, topicId }, 'Failed to start SLA timers (non-blocking)');
    return false;
  }
}

export async function cancelAllSlaTimers(userId: string, topicId: number): Promise<void> {
  logger.info({ userId, topicId }, 'Cancelling all SLA timers');

  const results = await Promise.allSettled([
    cancelSlaJob(userId, topicId, 'first'),
    cancelSlaJob(userId, topicId, 'second'),
    cancelSlaJob(userId, topicId, 'escalation'),
  ]);

  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length > 0) {
    logger.warn({ userId, topicId, failedCount: failed.length }, 'Some SLA timers failed to cancel');
  } else {
    logger.debug({ userId, topicId }, 'SLA timers cancelled');
  }
}
