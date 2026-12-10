import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import { getRedisConnection } from '../config/redis.js';
import { logger } from '../utils/logger.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { getSupportDesk } from '../bot/bot-registry.js';
import {
  getGroupAdmins,
  formatAdminMentions,
  sendDmToAdmins,
} from '../services/group.service.js';
import { messages, formatMessage } from '../config/messages.js';
import type { Settings } from '../config/settings.js';
import { getProjectSettings } from '../services/project-settings.service.js';
import { captureError, addBreadcrumb } from '../config/sentry.js';
import { escapeHtml } from '../utils/telegram-html.js';
import type { SlaJobData } from './queues.js';

let worker: Worker<SlaJobData> | null = null;

/** Тексты напоминаний с числами из настроек проекта, к которому относится обращение */
function buildSlaMessages(settings: Settings): Record<SlaJobData['level'], string> {
  return {
    first: formatMessage(messages.sla.first, { minutes: settings.sla.firstReminderMinutes }),
    second: formatMessage(messages.sla.second, { minutes: settings.sla.secondReminderMinutes }),
    escalation: formatMessage(messages.sla.escalation, {
      hours: settings.sla.escalationMinutes / 60,
    }),
  };
}

async function processSlaJob(job: Job<SlaJobData>): Promise<void> {
  const { userId, topicId, level } = job.data;

  addBreadcrumb('sla', `SLA ${level} reminder`, 'warning', { userId, topicId, level });
  logger.info({ userId, topicId, level, jobId: job.id }, 'Processing SLA job');

  const user = await userRepository.findById(userId);
  if (!user) {
    logger.warn({ userId, topicId, level }, 'SLA job: user not found');
    return;
  }

  if (user.status === 'CLOSED') {
    logger.debug({ userId, topicId, level }, 'SLA job: ticket already closed, skipping');
    return;
  }

  // Числа в тексте — по настройкам проекта обращения. Срок задачи выбран при постановке
  // в очередь; если владелец успел поменять настройки, текст покажет новые числа.
  const settings = await getProjectSettings(user.projectId);
  const desk = getSupportDesk(user.projectId);
  if (desk === null) {
    logger.warn(
      { projectId: user.projectId, userId, topicId, level },
      'SLA job: project support desk unavailable, skipping'
    );
    return;
  }

  let admins;
  try {
    admins = await getGroupAdmins(desk);
  } catch (error) {
    captureError(error, { userId, topicId, level, action: 'getGroupAdmins' });
    logger.error({ error, userId, topicId, level }, 'Failed to get group admins for SLA reminder');
    throw error;
  }

  if (admins.length === 0) {
    logger.error({ userId, topicId, level }, 'No human admins found for SLA reminder - notification will be ineffective');
  }

  const mentions = formatAdminMentions(admins);
  const baseMessage = buildSlaMessages(settings)[level];
  const message = `// ${baseMessage}\n${mentions}`;

  try {
    // HTML, не Markdown: в упоминаниях стоит имя администратора, а его
    // владелец волен написать что угодно — см. formatAdminMentions
    await desk.api.sendMessage(desk.groupId, message, {
      message_thread_id: topicId,
      parse_mode: 'HTML',
    });
  } catch (error) {
    captureError(error, { userId, topicId, level, action: 'sendSlaReminder' });
    logger.error({ error, userId, topicId, level }, 'Failed to send SLA reminder to topic');
    throw error;
  }

  if (level === 'escalation') {
    const groupIdForLink = String(desk.groupId).replace('-100', '');
    const topicLink = `https://t.me/c/${groupIdForLink}/${String(topicId)}`;
    const dmMessage = formatMessage(messages.sla.dmEscalation, {
      hours: settings.sla.escalationMinutes / 60,
      // Имя обратившегося приходит из Telegram и выбирается кем угодно —
      // самое опасное подстановочное значение из всех трёх
      firstName: escapeHtml(user.tgFirstName ?? 'Пользователь'),
      topicLink,
    });

    await sendDmToAdmins(desk.api, admins, dmMessage);
  }

  logger.info({ userId, topicId, level }, 'SLA reminder sent');
}

export function startSlaWorker(): Worker<SlaJobData> {
  if (worker) {
    return worker;
  }

  worker = new Worker<SlaJobData>('sla', processSlaJob, {
    connection: getRedisConnection(),
    concurrency: 5,
  });

  worker.on('completed', (job) => {
    logger.debug({ jobId: job.id }, 'SLA job completed');
  });

  worker.on('failed', (job, error) => {
    captureError(error, { jobId: job?.id, jobData: job?.data, action: 'slaJobFailed' });
    logger.error({ jobId: job?.id, error }, 'SLA job failed');
  });

  worker.on('error', (error) => {
    captureError(error, { action: 'slaWorkerError' });
    logger.error({ error }, 'SLA worker error');
  });

  logger.info('SLA worker started');
  return worker;
}

export async function stopSlaWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
    logger.info('SLA worker stopped');
  }
}
