import { scheduleSlaJob, cancelSlaJob } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';
import { slaDelays } from '../config/settings.js';
import { getSettingsForUserOrDefaults } from './project-settings.service.js';

export async function startSlaTimers(userId: string, topicId: number): Promise<boolean> {
  logger.info({ userId, topicId }, 'Starting SLA timers');

  try {
    // Сроки проекта берутся сейчас, в момент постановки: смена настроек проекта
    // не двигает задачи, уже стоящие в очереди. Число минут кладётся в задачу из того же
    // чтения, чтобы текст напоминания совпал с её сроком. Сбой чтения настроек — сроки
    // по умолчанию, напоминание не теряется
    const settings = await getSettingsForUserOrDefaults(userId, 'startSlaTimers');
    const timings = slaDelays(settings);
    const { firstReminderMinutes, secondReminderMinutes, escalationMinutes } = settings.sla;
    await Promise.all([
      scheduleSlaJob(
        { userId, topicId, level: 'first', minutes: firstReminderMinutes },
        timings.firstMs
      ),
      scheduleSlaJob(
        { userId, topicId, level: 'second', minutes: secondReminderMinutes },
        timings.secondMs
      ),
      scheduleSlaJob(
        { userId, topicId, level: 'escalation', minutes: escalationMinutes },
        timings.escalationMs
      ),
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
