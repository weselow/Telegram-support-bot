import type { User, TicketStatus } from '../generated/prisma/client.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { eventRepository } from '../db/repositories/event.repository.js';
import { updateTicketCard } from './topic.service.js';
import { cancelAllSlaTimers, startSlaTimers } from './sla.service.js';
import { notifyVisitorChannels } from '../channels/notify.js';
import type { SupportDesk } from './support-desk.js';
import { messages } from '../config/messages.js';
import { logger } from '../utils/logger.js';

export type StatusTrigger = 'SUPPORT_REPLY' | 'CLIENT_REPLY' | 'CLIENT_RESOLVED' | 'CLIENT_REOPEN';

interface StatusChangeResult {
  changed: boolean;
  oldStatus: TicketStatus;
  newStatus: TicketStatus;
}

function getNewStatus(currentStatus: TicketStatus, trigger: StatusTrigger): TicketStatus | null {
  if (trigger === 'SUPPORT_REPLY' && currentStatus === 'NEW') {
    return 'IN_PROGRESS';
  }
  if (trigger === 'CLIENT_REPLY' && currentStatus === 'WAITING_CLIENT') {
    return 'IN_PROGRESS';
  }
  if (trigger === 'CLIENT_RESOLVED' && currentStatus !== 'CLOSED') {
    return 'CLOSED';
  }
  if (trigger === 'CLIENT_REOPEN' && currentStatus === 'CLOSED') {
    return 'NEW';
  }
  return null;
}

function getEventType(trigger: StatusTrigger): 'CLOSED' | 'REOPENED' | 'STATUS_CHANGED' {
  if (trigger === 'CLIENT_RESOLVED') return 'CLOSED';
  if (trigger === 'CLIENT_REOPEN') return 'REOPENED';
  return 'STATUS_CHANGED';
}

/** Обновить карточку обращения; стола нет — карточку обновить негде, только warn */
async function updateCardOnStatusChange(
  desk: SupportDesk | null,
  user: User,
  cardMessageId: number,
  status: TicketStatus
): Promise<void> {
  if (desk === null) {
    logger.warn(
      { projectId: user.projectId, userId: user.id },
      'Project has no support group, ticket card not updated'
    );
    return;
  }

  try {
    await updateTicketCard(desk, cardMessageId, user, status);
  } catch (cardError) {
    logger.error({ error: cardError, userId: user.id }, 'Failed to update ticket card on auto status change');
  }
}

/**
 * Сменить статус по событию. desk null — у проекта нет бота или группы поддержки
 * (посетитель закрывает обращение сам, автозакрытие): статус, события и уведомление
 * посетителя идут как обычно, карточка не обновляется.
 */
export async function autoChangeStatus(
  desk: SupportDesk | null,
  user: User,
  trigger: StatusTrigger
): Promise<StatusChangeResult> {
  const oldStatus = user.status;
  const newStatus = getNewStatus(oldStatus, trigger);

  if (!newStatus) {
    return { changed: false, oldStatus, newStatus: oldStatus };
  }

  try {
    await userRepository.updateStatus(user.id, newStatus);

    await eventRepository.create({
      userId: user.id,
      eventType: getEventType(trigger),
      oldValue: oldStatus,
      newValue: newStatus,
    });

    await notifyVisitorChannels(user, 'notifyStatusChanged', (channel) =>
      channel.notifyStatusChanged?.(user, newStatus)
    );

    if (user.cardMessageId) {
      await updateCardOnStatusChange(desk, user, user.cardMessageId, newStatus);
    }

    logger.info({ userId: user.id, oldStatus, newStatus, trigger }, 'Auto status change');
    return { changed: true, oldStatus, newStatus };
  } catch (error) {
    logger.error({ error, userId: user.id, trigger }, 'Failed to auto change status');
    return { changed: false, oldStatus, newStatus: oldStatus };
  }
}

/**
 * Вернуть закрытое обращение в работу: перевести статус, сообщить об этом
 * в тему поддержки и завести отсчёт SLA заново, сняв прежние таймеры.
 *
 * Единственный порядок переоткрытия для всех каналов — личных сообщений,
 * онбординга и веб-чата. Возвращает true, если обращение действительно
 * переоткрыто; для незакрытого обращения не делает ничего.
 *
 * Ошибки наружу не глушатся: каждый вызывающий обрабатывает их по-своему.
 */
export async function reopenTicket(
  desk: SupportDesk,
  user: User,
  topicId: number
): Promise<boolean> {
  const result = await autoChangeStatus(desk, user, 'CLIENT_REOPEN');

  if (!result.changed) {
    return false;
  }

  await desk.api.sendMessage(desk.groupId, messages.reopened, {
    message_thread_id: topicId,
  });

  await cancelAllSlaTimers(user.id, topicId);
  await startSlaTimers(user.id, topicId);

  return true;
}
