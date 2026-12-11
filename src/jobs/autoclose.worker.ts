import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import type { User } from '../generated/prisma/client.js';
import { getRedisConnection } from '../config/redis.js';
import { logger } from '../utils/logger.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { eventRepository } from '../db/repositories/event.repository.js';
import { updateTicketCard } from '../services/topic.service.js';
import { getSupportDesk } from '../bot/bot-registry.js';
import { notifyVisitorChannels } from '../channels/notify.js';
import { messages, formatMessage } from '../config/messages.js';
import { getProjectSettings } from '../services/project-settings.service.js';
import { captureError, addBreadcrumb } from '../config/sentry.js';
import type { AutocloseJobData } from './queues.js';

let worker: Worker<AutocloseJobData> | null = null;

/**
 * Сотрудникам: закрыть карточку и написать в тему. Стола нет (у проекта нет бота или
 * группы) — обращение всё равно закрыто, как «вопрос решён» в личке; карточку и тему
 * обновить негде, только warn.
 */
async function notifySupportDesk(user: User, topicId: number, days: number): Promise<void> {
  const userId = user.id;
  const desk = getSupportDesk(user.projectId);
  if (desk === null) {
    logger.warn(
      { projectId: user.projectId, userId, topicId },
      'Autoclose job: project support desk unavailable, card and topic not updated'
    );
    return;
  }

  if (user.cardMessageId) {
    try {
      await updateTicketCard(desk, user.cardMessageId, user, 'CLOSED');
    } catch (error) {
      captureError(error, { userId, topicId, action: 'autocloseUpdateCard' });
      logger.error({ error, userId, topicId }, 'Failed to update ticket card on autoclose');
    }
  }

  try {
    const topicMessage = formatMessage(messages.autoclose.topic, { days });
    await desk.api.sendMessage(desk.groupId, topicMessage, {
      message_thread_id: topicId,
    });
  } catch (error) {
    captureError(error, { userId, topicId, action: 'autocloseNotifyTopic' });
    logger.error({ error, userId, topicId }, 'Failed to send autoclose message to topic');
  }
}

async function processAutocloseJob(job: Job<AutocloseJobData>): Promise<void> {
  const { userId, topicId } = job.data;

  addBreadcrumb('autoclose', 'Autoclose ticket', 'info', { userId, topicId });
  logger.info({ userId, topicId, jobId: job.id }, 'Processing autoclose job');

  const user = await userRepository.findById(userId);
  if (!user) {
    logger.warn({ userId, topicId }, 'Autoclose job: user not found');
    return;
  }

  if (user.status !== 'WAITING_CLIENT') {
    logger.debug(
      { userId, topicId, status: user.status },
      'Autoclose job: status changed, skipping'
    );
    return;
  }

  if (user.topicId !== topicId) {
    logger.info({ userId, topicId, currentTopicId: user.topicId }, 'Тема посетителя изменилась, автозакрытие пропущено');
    return;
  }

  // Число дней в текстах темы и посетителю — то, с которым задача поставлена; у старой задачи без
  // числа — из текущих настроек проекта. Читаем до закрытия: сбой чтения повторит
  // задачу, а не оставит закрытое без сообщения.
  const days = job.data.days ?? (await getProjectSettings(user.projectId)).autoclose.days;
  try {
    await userRepository.updateStatus(userId, 'CLOSED');
  } catch (error) {
    captureError(error, { userId, topicId, action: 'autocloseUpdateStatus' });
    logger.error({ error, userId, topicId }, 'Failed to update status to CLOSED');
    throw error;
  }

  try {
    await eventRepository.create({
      userId,
      eventType: 'CLOSED',
      oldValue: 'WAITING_CLIENT',
      newValue: 'CLOSED',
    });
  } catch (error) {
    captureError(error, { userId, topicId, action: 'autocloseCreateEvent' });
    logger.error({ error, userId, topicId }, 'Failed to create autoclose event');
  }

  // Статус здесь меняет сам воркер, а не autoChangeStatus, — виджет оповещаем отдельно
  await notifyVisitorChannels(user, 'notifyStatusChanged', (channel) =>
    channel.notifyStatusChanged?.(user, 'CLOSED')
  );

  await notifyVisitorChannels(user, 'notifyAutoclosed', (channel) =>
    channel.notifyAutoclosed?.(user, days)
  );

  await notifySupportDesk(user, topicId, days);

  logger.info({ userId, topicId }, 'Ticket autoclosed successfully');
}

export function startAutocloseWorker(): Worker<AutocloseJobData> {
  if (worker) {
    return worker;
  }

  worker = new Worker<AutocloseJobData>('autoclose', processAutocloseJob, {
    connection: getRedisConnection(),
    concurrency: 5,
  });

  worker.on('completed', (job) => {
    logger.debug({ jobId: job.id }, 'Autoclose job completed');
  });

  worker.on('failed', (job, error) => {
    captureError(error, { jobId: job?.id, jobData: job?.data, action: 'autocloseJobFailed' });
    logger.error({ jobId: job?.id, error }, 'Autoclose job failed');
  });

  worker.on('error', (error) => {
    captureError(error, { action: 'autocloseWorkerError' });
    logger.error({ error }, 'Autoclose worker error');
  });

  logger.info('Autoclose worker started');
  return worker;
}

export async function stopAutocloseWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
    logger.info('Autoclose worker stopped');
  }
}
