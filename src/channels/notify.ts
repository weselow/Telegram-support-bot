import type { User } from '../generated/prisma/client.js';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';
import { recordTelegramFailure } from '../services/project-event.service.js';
import { getVisitorChannels, visitorChannels } from './index.js';
import type { VisitorChannel } from './types.js';

/**
 * Сообщить о событии во все каналы посетителя: сначала личка, потом виджет.
 *
 * notify вызывает нужную необязательную функцию модуля; канал, у которого её нет,
 * возвращает undefined и пропускается. Отказ одного канала не мешает остальным и не
 * прерывает вызывающего: он уходит в журнал и в Sentry. action — название события
 * для журнала.
 */
export async function notifyVisitorChannels(
  visitor: Pick<User, 'id' | 'projectId' | 'tgUserId' | 'webSessionId'>,
  action: string,
  notify: (channel: VisitorChannel) => Promise<void> | undefined
): Promise<void> {
  for (const name of getVisitorChannels(visitor)) {
    try {
      await notify(visitorChannels[name]);
    } catch (error) {
      await recordTelegramFailure(visitor.projectId, error, 'visitor');
      captureError(error, { userId: visitor.id, channel: name, action });
      logger.error(
        { error, userId: visitor.id, channel: name, action },
        'Failed to notify visitor channel'
      );
    }
  }
}
