import type { MessageChannel, User } from '../generated/prisma/client.js';
import type { VisitorChannel } from './types.js';
import { telegramVisitor } from './telegram-visitor.js';
import { webVisitor } from './web-visitor.js';

export type {
  DeliveryFailureReason,
  DeliveryResult,
  SupportReply,
  VisitorChannel,
} from './types.js';

/** Модуль на каждый канал посетителя: личка Telegram и виджет на сайте */
export const visitorChannels: Record<MessageChannel, VisitorChannel> = {
  TELEGRAM: telegramVisitor,
  WEB: webVisitor,
};

/** Каналы, к которым привязан посетитель: сначала личка, потом виджет */
export function getVisitorChannels(
  visitor: Pick<User, 'tgUserId' | 'webSessionId'>
): MessageChannel[] {
  const channels: MessageChannel[] = [];
  if (visitor.tgUserId) {
    channels.push('TELEGRAM');
  }
  if (visitor.webSessionId) {
    channels.push('WEB');
  }
  return channels;
}
