import { scheduleAutocloseJob, cancelAutocloseJob } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';
import { autocloseDelayMs } from '../config/settings.js';
import { getSettingsForUserOrDefaults } from './project-settings.service.js';

export async function startAutocloseTimer(userId: string, topicId: number): Promise<boolean> {
  try {
    // Срок проекта берётся сейчас, в момент постановки: смена настроек проекта
    // не двигает задачи, уже стоящие в очереди. Сбой чтения настроек — срок по умолчанию,
    // автозакрытие не теряется. Число дней кладётся в задачу из того же чтения —
    // текст в теме совпадёт с её сроком
    const settings = await getSettingsForUserOrDefaults(userId, 'startAutocloseTimer');
    logger.info({ userId, topicId, days: settings.autoclose.days }, 'Starting autoclose timer');
    await scheduleAutocloseJob(
      { userId, topicId, days: settings.autoclose.days },
      autocloseDelayMs(settings)
    );
    logger.debug({ userId, topicId }, 'Autoclose timer scheduled');
    return true;
  } catch (error) {
    logger.error({ error, userId, topicId }, 'Failed to start autoclose timer (non-blocking)');
    return false;
  }
}

export async function cancelAutocloseTimer(userId: string, topicId: number): Promise<void> {
  logger.info({ userId, topicId }, 'Cancelling autoclose timer');

  try {
    await cancelAutocloseJob(userId, topicId);
    logger.debug({ userId, topicId }, 'Autoclose timer cancelled');
  } catch (error) {
    logger.warn({ error, userId, topicId }, 'Failed to cancel autoclose timer');
  }
}
