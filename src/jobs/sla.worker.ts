import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import { getRedisConnection } from '../config/redis.js';
import { logger } from '../utils/logger.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { eventRepository } from '../db/repositories/event.repository.js';
import { getSupportDesk } from '../bot/bot-registry.js';
import {
  getGroupAdmins,
  formatAdminMentions,
  sendDmToAdmins,
} from '../services/group.service.js';
import type { AdminInfo } from '../services/group.service.js';
import type { SupportDesk } from '../services/support-desk.js';
import { messages, formatMessage } from '../config/messages.js';
import type { Settings } from '../config/settings.js';
import {
  getEscalationRecipient,
  getProjectSettings,
} from '../services/project-settings.service.js';
import { captureError, addBreadcrumb } from '../config/sentry.js';
import { escapeHtml } from '../utils/telegram-html.js';
import type { SlaJobData } from './queues.js';

let worker: Worker<SlaJobData> | null = null;

/** Срок уровня в настройках проекта — для задач, поставленных без числа минут */
const SETTINGS_MINUTES: Record<SlaJobData['level'], (settings: Settings) => number> = {
  first: (settings) => settings.sla.firstReminderMinutes,
  second: (settings) => settings.sla.secondReminderMinutes,
  escalation: (settings) => settings.sla.escalationMinutes,
};

/**
 * Срок, которым подписать напоминание: из задачи, а у старой задачи без числа — из
 * текущих настроек проекта обращения. Сбой чтения настроек пробрасывается: задача повторится.
 */
async function reminderMinutes(data: SlaJobData, projectId: number): Promise<number> {
  if (data.minutes !== undefined) {
    return data.minutes;
  }
  return SETTINGS_MINUTES[data.level](await getProjectSettings(projectId));
}

/** Текст напоминания уровня; эскалация — в часах */
function buildSlaMessage(level: SlaJobData['level'], minutes: number): string {
  if (level === 'escalation') {
    return formatMessage(messages.sla.escalation, { hours: minutes / 60 });
  }
  return formatMessage(level === 'first' ? messages.sla.first : messages.sla.second, { minutes });
}

/**
 * Личное «сообщение старшему»: выбранному на вкладке «Сроки», иначе владельцу
 * аккаунта. Старший не известен, не нажимал у бота «Старт» или его не удалось
 * прочитать — сообщение уходит администраторам группы, как до выбора старшего:
 * сообщение в теме уже ушло, и повтор задачи задвоил бы его.
 */
async function sendEscalationDm(
  desk: SupportDesk,
  admins: AdminInfo[],
  message: string
): Promise<void> {
  const { projectId } = desk;
  let senior: bigint | null;
  try {
    senior = await getEscalationRecipient(projectId);
  } catch (error) {
    logger.error({ error, projectId }, 'Cannot read the escalation senior, admins notified instead');
    captureError(error, { action: 'getEscalationRecipient', projectId });
    senior = null;
  }
  if (senior === null) {
    await sendDmToAdmins(desk.api, admins, message);
    return;
  }
  const seniorId = Number(senior);
  try {
    await desk.api.sendMessage(seniorId, message, { parse_mode: 'HTML' });
    logger.info({ projectId, seniorId }, 'Escalation DM sent to the senior');
  } catch (error) {
    logger.error(
      { error, projectId, seniorId },
      'Escalation DM to the senior failed (bot not started?), admins notified instead'
    );
    captureError(error, { action: 'sendEscalationDm', projectId, seniorId });
    await sendDmToAdmins(
      desk.api,
      admins.filter((admin) => admin.userId !== seniorId),
      message
    );
  }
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

  if (user.topicId !== topicId) {
    logger.info({ userId, topicId, currentTopicId: user.topicId }, 'Тема посетителя изменилась, напоминание пропущено');
    return;
  }

  // Число в тексте — то, с которым задача поставлена: владелец мог с тех пор поменять
  // настройки, а срок задачи от этого не сдвинулся
  const minutes = await reminderMinutes(job.data, user.projectId);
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
  const baseMessage = buildSlaMessage(level, minutes);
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
      hours: minutes / 60,
      // Имя обратившегося приходит из Telegram и выбирается кем угодно —
      // самое опасное подстановочное значение из всех трёх
      firstName: escapeHtml(user.tgFirstName ?? 'Пользователь'),
      topicLink,
    });

    await sendEscalationDm(desk, admins, dmMessage);
  }

  try {
    await eventRepository.create({ userId, eventType: 'SLA_REMINDER', newValue: level });
  } catch (error) {
    logger.error({ error, userId, topicId, level }, 'Не удалось записать событие отправленного напоминания');
    captureError(error, { userId, topicId, level, action: 'recordSlaReminder' });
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
