import type { MessageChannel, User } from '../generated/prisma/client.js';
import type { VisitorChannel } from './types.js';
import { webVisitor } from './web-visitor.js';

export type { DeliveryResult, SupportReply, VisitorChannel } from './types.js';

/**
 * Модуль на каждый канал посетителя. Модуля лички Telegram ещё нет, поэтому словарь
 * пока неполный (Partial); с появлением telegramVisitor тип станет полным Record.
 */
export const visitorChannels: Partial<Record<MessageChannel, VisitorChannel>> = {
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
