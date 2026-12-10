import type { User, MessageMap, TicketStatus } from '../generated/prisma/client.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { webLinkTokenRepository } from '../db/repositories/web-link-token.repository.js';
import { sendTicketCard, type SendTicketCardOptions } from './topic.service.js';
import { startSlaTimers } from './sla.service.js';
import { autoChangeStatus } from './status.service.js';
import { acceptVisitorMessage, type VisitorMessage } from './visitor-message.service.js';
import { acquireLock, releaseLock } from './lock.service.js';
import { sendToUser } from '../http/ws/connection-manager.js';
import { messages } from '../config/messages.js';
import { bot } from '../bot/bot.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { buildMediaUrls } from '../utils/media.js';
import type { FileCategory } from '../utils/file-validation.js';

export interface InitSessionResult {
  sessionId: string;
  isNewSession: boolean;
  hasHistory: boolean;
  telegramLinked: boolean;
  status: TicketStatus;
}

export interface ChatMessage {
  id: string;
  text: string;
  from: 'user' | 'support';
  channel: 'web' | 'telegram';
  timestamp: string;
  imageUrl?: string;
  voiceUrl?: string;
  voiceDuration?: number;
  fileUrl?: string;
}

export interface HistoryResult {
  messages: ChatMessage[];
  hasMore: boolean;
  oldestId?: string | undefined;
}

export interface ChatStatus {
  ticketId: string;
  status: TicketStatus;
  telegramLinked: boolean;
  telegramUsername?: string | undefined;
  createdAt: string;
  lastMessageAt?: string | undefined;
}

export interface LinkTelegramResult {
  token: string;
  telegramUrl: string;
  expiresAt: string;
}

export interface FileUploadResult {
  messageId: string;
  type: FileCategory;
  fileName: string;
  fileSize: number;
  mimeType: string;
  timestamp: string;
}

function mapMessageToChat(msg: MessageMap): ChatMessage {
  const media = buildMediaUrls(msg);

  return {
    id: msg.id,
    text: msg.text ?? '',
    from: msg.direction === 'USER_TO_SUPPORT' ? 'user' : 'support',
    channel: msg.channel === 'WEB' ? 'web' : 'telegram',
    timestamp: msg.createdAt.toISOString(),
    ...(media.imageUrl && { imageUrl: media.imageUrl }),
    ...(media.voiceUrl && { voiceUrl: media.voiceUrl }),
    ...(media.fileUrl && { fileUrl: media.fileUrl }),
    ...(media.voiceDuration !== undefined && { voiceDuration: media.voiceDuration }),
  };
}

/**
 * Load the web user behind a session, failing when the session is unknown.
 */
async function requireWebUser(sessionId: string): Promise<User> {
  const user = await userRepository.findByWebSessionId(sessionId);
  if (!user) {
    throw new Error('Session not found');
  }

  return user;
}

/**
 * Send onboarding messages to a web user after their first message.
 * Messages are saved to database and sent via WebSocket.
 */
async function sendWebOnboardingMessages(userId: string, topicId: number): Promise<void> {
  const onboardingTexts = [
    messages.webOnboarding.ticketCreated,
    messages.webOnboarding.askPhone,
  ];

  for (const text of onboardingTexts) {
    // Save to database
    const savedMessage = await messageRepository.createWebMessage({
      userId,
      topicMessageId: undefined, // System messages, not from topic
      direction: 'SUPPORT_TO_USER',
      channel: 'WEB',
      text,
    });

    // Send via WebSocket
    sendToUser(userId, 'message', {
      id: savedMessage.id,
      text,
      from: 'support',
      channel: 'web',
      timestamp: savedMessage.createdAt.toISOString(),
    });
  }

  logger.info({ userId, topicId }, 'Web onboarding messages sent');
}

/**
 * Create a forum topic for a web user together with its ticket card,
 * onboarding messages and SLA timers.
 */
async function createTopic(user: User, sessionId: string): Promise<number> {
  const topicName = `Web: ${sessionId.slice(0, 8)}`;
  logger.info({ sessionId, topicName }, 'Creating forum topic for web user');

  const topic = await bot.api.createForumTopic(env.SUPPORT_GROUP_ID, topicName);
  const topicId = topic.message_thread_id;
  await userRepository.updateTopicId(user.id, topicId);

  logger.info({ sessionId, topicId }, 'Forum topic created for web user');

  const webUserInfo = {
    tgUserId: 0,
    firstName: 'Web User',
  };
  const cardOptions: SendTicketCardOptions = {
    sourceUrl: user.sourceUrl ?? undefined,
    sourceCity: user.sourceCity ?? undefined,
    sourceIp: user.sourceIp ?? undefined,
  };
  await sendTicketCard(bot.api, topicId, user.id, webUserInfo, cardOptions);

  await sendWebOnboardingMessages(user.id, topicId);
  await startSlaTimers(user.id, topicId);

  return topicId;
}

/**
 * Return the topic of a web user, creating it on first contact.
 * A message and a file upload can arrive at the same time, so topic creation
 * runs under a lock and re-reads the user: a parallel request may have created
 * the topic while we were waiting. Without the lock (Redis down) the re-read
 * still removes most of the race.
 */
async function ensureTopic(user: User, sessionId: string): Promise<number> {
  if (user.topicId) {
    return user.topicId;
  }

  const lockKey = `topic:${user.id}`;
  const lockToken = await acquireLock(lockKey);

  try {
    const currentUser = await userRepository.findById(user.id);
    if (currentUser?.topicId) {
      logger.info(
        { userId: user.id, topicId: currentUser.topicId },
        'Topic already created by a parallel request'
      );
      return currentUser.topicId;
    }

    return await createTopic(user, sessionId);
  } finally {
    if (lockToken) {
      await releaseLock(lockKey, lockToken);
    }
  }
}

/**
 * Resolve the history record a reply points at.
 * Returns undefined when the reference is unknown or belongs to another user.
 */
async function findReplyTarget(
  replyTo: string | undefined,
  userId: string
): Promise<MessageMap | undefined> {
  if (!replyTo) {
    return undefined;
  }

  const replyToMessage = await messageRepository.findById(replyTo);
  if (replyToMessage?.userId === userId) {
    return replyToMessage;
  }

  return undefined;
}

/**
 * Accept a widget message through the core: the topic is created on first contact,
 * everything else (reopen, show to support, history, status) is common to all channels.
 */
async function acceptWebMessage(
  user: User,
  sessionId: string,
  message: VisitorMessage
): Promise<MessageMap> {
  const topicId = await ensureTopic(user, sessionId);
  const { record } = await acceptVisitorMessage(bot.api, user, topicId, message);
  if (!record) {
    throw new Error('Web message was not shown to support');
  }

  return record;
}

/**
 * Tell support in the topic that the client has closed the ticket.
 */
async function notifyTopicAboutClose(
  topicId: number,
  resolved: boolean,
  feedback?: string
): Promise<void> {
  const message = resolved
    ? `[WEB] ✅ Клиент закрыл тикет: "${feedback ?? 'Вопрос решён'}"`
    : `[WEB] ❌ Клиент закрыл тикет без решения`;

  await bot.api.sendMessage(Number(env.SUPPORT_GROUP_ID), message, {
    message_thread_id: topicId,
  });
}

/**
 * Whether the page a returning visitor is on should replace the stored one:
 * only before the topic exists and only when it is a different page.
 */
function shouldUpdateSourceUrl(user: User, sourceUrl: string | undefined): sourceUrl is string {
  return !!sourceUrl && user.topicId === null && user.sourceUrl !== sourceUrl;
}

/**
 * Initialize or resume a web chat session
 */
export async function initSession(
  sessionId: string,
  sourceUrl?: string,
  sourceCity?: string,
  sourceIp?: string
): Promise<InitSessionResult> {
  let user = await userRepository.findByWebSessionId(sessionId);
  const isNewSession = user === null;

  if (!user) {
    user = await userRepository.createWebUser({
      webSessionId: sessionId,
      sourceUrl,
      sourceCity,
      sourceIp,
    });
    logger.info({ userId: user.id, sessionId }, 'Created new web chat user');
  } else if (shouldUpdateSourceUrl(user, sourceUrl)) {
    // The session is created on the first page load, the ticket card only on the
    // first message. Until the topic exists the card should show the page the
    // visitor is on right now, not the page they entered the site from.
    await userRepository.updateSourceUrl(user.id, sourceUrl);
    logger.info({ userId: user.id, sessionId, sourceUrl }, 'Updated web chat source url');
  }

  const history = await messageRepository.getHistory(user.id, { limit: 1 });

  return {
    sessionId,
    isNewSession,
    hasHistory: history.length > 0,
    telegramLinked: user.tgUserId !== null,
    status: user.status,
  };
}

/**
 * Get chat history for a user
 */
export async function getHistory(
  sessionId: string,
  options: { limit?: number | undefined; before?: string | undefined; after?: string | undefined } = {}
): Promise<HistoryResult> {
  const user = await requireWebUser(sessionId);

  const limit = Math.min(options.limit ?? 50, 100);
  const history = await messageRepository.getHistory(user.id, {
    limit: limit + 1, // Fetch one extra to check if there are more
    before: options.before,
    after: options.after,
  });

  const hasMore = history.length > limit;
  const resultMessages = hasMore ? history.slice(0, -1) : history;

  // The repository sorts ascending for `after`, descending otherwise.
  // Reverse it so both branches end up newest first.
  if (options.after) {
    resultMessages.reverse();
  }

  return {
    messages: resultMessages.map(mapMessageToChat),
    hasMore,
    oldestId: resultMessages[resultMessages.length - 1]?.id,
  };
}

/**
 * Get chat status
 */
export async function getStatus(sessionId: string): Promise<ChatStatus> {
  const user = await requireWebUser(sessionId);

  const history = await messageRepository.getHistory(user.id, { limit: 1 });
  const lastMessage = history[0];

  return {
    ticketId: user.id,
    status: user.status,
    telegramLinked: user.tgUserId !== null,
    telegramUsername: user.tgUsername ?? undefined,
    createdAt: user.createdAt.toISOString(),
    lastMessageAt: lastMessage?.createdAt.toISOString(),
  };
}

/**
 * Send a message from web chat
 */
export async function sendMessage(sessionId: string, text: string, replyTo?: string): Promise<ChatMessage> {
  const user = await requireWebUser(sessionId);
  const replyTarget = await findReplyTarget(replyTo, user.id);

  const message = await acceptWebMessage(user, sessionId, {
    channel: 'WEB',
    text,
    replyTo: replyTarget,
  });

  logger.info({ userId: user.id, messageId: message.id }, 'Web message sent to topic');

  return mapMessageToChat(message);
}

/**
 * Generate link for migrating to Telegram
 */
export async function linkTelegram(sessionId: string): Promise<LinkTelegramResult> {
  const user = await requireWebUser(sessionId);

  const linkToken = await webLinkTokenRepository.create(user.id);
  const botUsername = env.BOT_USERNAME;
  const telegramUrl = `https://t.me/${botUsername}?start=${linkToken.token}`;

  logger.info({ userId: user.id, token: linkToken.token }, 'Created Telegram link token');

  return {
    token: linkToken.token,
    telegramUrl,
    expiresAt: linkToken.expiresAt.toISOString(),
  };
}

/**
 * Close ticket from web chat
 */
export async function closeTicket(
  sessionId: string,
  resolved: boolean,
  feedback?: string
): Promise<{ ticketId: string; status: string; closedAt: string }> {
  const user = await requireWebUser(sessionId);

  if (user.status === 'CLOSED') {
    throw new Error('Ticket already closed');
  }

  const result = await autoChangeStatus(bot.api, user, 'CLIENT_RESOLVED');
  if (!result.changed) {
    throw new Error('Failed to close ticket');
  }

  if (user.topicId) {
    await notifyTopicAboutClose(user.topicId, resolved, feedback);
  }

  logger.info({ userId: user.id, resolved, feedback }, 'Web ticket closed');

  return {
    ticketId: user.id,
    status: 'CLOSED',
    closedAt: new Date().toISOString(),
  };
}

/**
 * Process link token from Telegram /start command
 */
export async function processLinkToken(
  token: string,
  tgUserId: bigint,
  tgUsername: string | null,
  tgFirstName: string
): Promise<User | null> {
  const linkToken = await webLinkTokenRepository.findValidByToken(token);
  if (!linkToken) {
    return null;
  }

  // Mark token as used
  await webLinkTokenRepository.markUsed(linkToken.id);

  // Link Telegram account to web user
  const user = await userRepository.linkTelegramAccount(
    linkToken.userId,
    tgUserId,
    tgUsername,
    tgFirstName
  );

  logger.info(
    { userId: user.id, tgUserId: String(tgUserId), token },
    'Telegram account linked to web session'
  );

  return user;
}

/**
 * Send a file from web chat
 */
export async function sendFile(
  sessionId: string,
  fileBuffer: Buffer,
  fileName: string,
  mimeType: string,
  category: FileCategory
): Promise<FileUploadResult> {
  const user = await requireWebUser(sessionId);

  const message = await acceptWebMessage(user, sessionId, {
    channel: 'WEB',
    text: '',
    attachment: {
      content: fileBuffer,
      fileName,
      mediaType: category === 'image' ? 'IMAGE' : 'DOCUMENT',
    },
  });

  logger.info({ userId: user.id, messageId: message.id, fileName, category }, 'Web file sent to topic');

  return {
    messageId: message.id,
    type: category,
    fileName,
    fileSize: fileBuffer.length,
    mimeType,
    timestamp: message.createdAt.toISOString(),
  };
}
