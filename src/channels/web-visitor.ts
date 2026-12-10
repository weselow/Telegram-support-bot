import { sendToUser } from '../http/ws/connection-manager.js';
import { logger } from '../utils/logger.js';
import { buildMediaUrls } from '../utils/media.js';
import type { VisitorChannel } from './types.js';

/**
 * Виджет на сайте. Посетитель не на связи — не ошибка: ответ он увидит в истории,
 * когда откроет чат.
 */
export const webVisitor: VisitorChannel = {
  deliverReply(visitor, reply, record) {
    const media = buildMediaUrls(reply, visitor.projectId);
    if (!reply.text && !media.imageUrl && !media.voiceUrl && !media.fileUrl) {
      return Promise.resolve({ delivered: false });
    }

    sendToUser(visitor.id, 'message', {
      id: record.id,
      text: reply.text,
      from: 'support',
      channel: record.channel === 'WEB' ? 'web' : 'telegram',
      timestamp: record.createdAt.toISOString(),
      // Запись сообщения, на которое сотрудник ответил; её же виджет называет
      // в replyTo, когда посетитель отвечает сотруднику
      ...(reply.replyTo && { replyTo: reply.replyTo.id }),
      ...(media.imageUrl && { imageUrl: media.imageUrl }),
      ...(media.voiceUrl && { voiceUrl: media.voiceUrl }),
      ...(media.fileUrl && { fileUrl: media.fileUrl }),
      ...(media.voiceDuration !== undefined && { voiceDuration: media.voiceDuration }),
    });
    return Promise.resolve({ delivered: true });
  },

  notifyStatusChanged(visitor, status) {
    const sent = sendToUser(visitor.id, 'status', { status });
    if (!sent) {
      logger.warn(
        { userId: visitor.id, webSessionId: visitor.webSessionId },
        'Failed to send status update to web client'
      );
    }
    return Promise.resolve();
  },

  notifyChannelLinked(visitor, accountName) {
    sendToUser(visitor.id, 'channel_linked', { telegram: accountName });
    return Promise.resolve();
  },
};
