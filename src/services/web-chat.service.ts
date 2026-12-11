import type { User, MessageMap, TicketStatus } from '../generated/prisma/client.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { webLinkTokenRepository } from '../db/repositories/web-link-token.repository.js';
import { openSupportTicket, topicLockKey } from './topic.service.js';
import { autoChangeStatus } from './status.service.js';
import {
  acceptVisitorMessage,
  recordUnshownVisitorMessage,
  type VisitorMessage,
} from './visitor-message.service.js';
import { sendToUser } from '../http/ws/connection-manager.js';
import { getVisitorText, type VisitorTextKey } from './visitor-texts.service.js';
import { getProjectBot, getSupportDesk } from '../bot/bot-registry.js';
import type { SupportDesk } from './support-desk.js';
import { logger } from '../utils/logger.js';
import { buildMediaUrls } from '../utils/media.js';
import type { FileCategory } from '../utils/file-validation.js';
import { PROJECT_BOT_NOT_RUNNING, SESSION_OF_OTHER_PROJECT } from '../constants/errors.js';
import { captureError } from '../config/sentry.js';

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

/** Сообщение для виджета; адреса вложений подписаны для проекта посетителя */
function mapMessageToChat(msg: MessageMap, projectId: number): ChatMessage {
  const media = buildMediaUrls(msg, projectId);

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
 * Стол поддержки проекта посетителя. Бот проекта не запущен или группы нет — сообщение
 * некуда показать сотрудникам: посетитель получает ошибку, как при потерянной группе.
 */
function getDeskForVisitor(user: User): SupportDesk {
  const desk = getSupportDesk(user.projectId);
  if (desk === null) {
    logger.warn(
      { projectId: user.projectId, userId: user.id },
      'Project support desk unavailable, web chat request refused'
    );
    throw new Error('Support desk unavailable');
  }

  return desk;
}

/**
 * Send onboarding messages to a web user after their first message.
 * Messages are saved to database and sent via WebSocket. The texts come from
 * the project of the visitor (visitor-texts.service).
 */
async function sendWebOnboardingMessages(
  user: Pick<User, 'id' | 'projectId'>,
  topicId: number
): Promise<void> {
  const keys: VisitorTextKey[] = ['webOnboarding.ticketCreated', 'webOnboarding.askPhone'];

  for (const key of keys) {
    const text = await getVisitorText(user.projectId, key);

    // Save to database
    const savedMessage = await messageRepository.createWebMessage({
      userId: user.id,
      topicMessageId: undefined, // System messages, not from topic
      direction: 'SUPPORT_TO_USER',
      channel: 'WEB',
      text,
    });

    // Send via WebSocket
    sendToUser(user.id, 'message', {
      id: savedMessage.id,
      text,
      from: 'support',
      channel: 'web',
      timestamp: savedMessage.createdAt.toISOString(),
    });
  }

  logger.info({ userId: user.id, topicId }, 'Web onboarding messages sent');
}

/**
 * Return the visitor with their topic, opening the ticket for support on first contact.
 * A message and a file upload can arrive at the same time: openSupportTicket opens it
 * once. The visitor already exists here, so only the topic number is saved; the greeting
 * goes out from whichever request actually opened the ticket.
 */
async function ensureTopic(
  desk: SupportDesk,
  user: User,
  sessionId: string
): Promise<{ visitor: User; topicId: number }> {
  if (user.topicId) {
    return { visitor: user, topicId: user.topicId };
  }

  const opened = await openSupportTicket(desk, {
    visitorKey: topicLockKey(user),
    topicName: `Web: ${sessionId.slice(0, 8)}`,
    card: {
      sourceUrl: user.sourceUrl ?? undefined,
      sourceCity: user.sourceCity ?? undefined,
      sourceIp: user.sourceIp ?? undefined,
    },
    findVisitor: () => userRepository.findById(user.id),
    saveTopic: (topicId) => userRepository.updateTopicId(user.id, topicId),
  });

  if (opened.created) {
    try {
      await sendWebOnboardingMessages(user, opened.topicId);
    } catch (error) {
      const context = { userId: user.id, topicId: opened.topicId };
      logger.error({ err: error, ...context }, 'Web onboarding messages failed');
      captureError(error, { action: 'sendWebOnboardingMessages', ...context });
    }
  }

  return opened;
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
 * Стол поддержки для нового сообщения посетителя. Стола нет (бот проекта не запущен
 * или группа не задана) — сообщение не теряется: оно записывается в историю
 * недоставленным с причиной no_support_desk, а посетитель получает прежнюю ошибку.
 */
async function deskForMessage(user: User, message: VisitorMessage): Promise<SupportDesk> {
  try {
    return getDeskForVisitor(user);
  } catch (error) {
    // getDeskForVisitor отказывает только без стола, поэтому причина — код, а не текст её ошибки
    await recordUnshownVisitorMessage(user.id, message, 'no_support_desk');
    throw error;
  }
}

/**
 * Тема обращения для нового сообщения посетителя. Открыть её не удалось — сообщение
 * не теряется: оно записывается в историю недоставленным с причиной отказа,
 * а посетитель получает прежнюю ошибку.
 */
async function topicForMessage(
  desk: SupportDesk,
  user: User,
  sessionId: string,
  message: VisitorMessage
): Promise<{ visitor: User; topicId: number }> {
  try {
    return await ensureTopic(desk, user, sessionId);
  } catch (error) {
    await recordUnshownVisitorMessage(user.id, message, error);
    throw error;
  }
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
  const desk = await deskForMessage(user, message);
  const { visitor, topicId } = await topicForMessage(desk, user, sessionId, message);
  const { record } = await acceptVisitorMessage(desk, visitor, topicId, message);
  if (!record) {
    throw new Error('Web message was not shown to support');
  }

  return record;
}

/**
 * Tell support in the topic that the client has closed the ticket.
 */
async function notifyTopicAboutClose(
  desk: SupportDesk,
  topicId: number,
  resolved: boolean,
  feedback?: string
): Promise<void> {
  const message = resolved
    ? `[WEB] ✅ Клиент закрыл тикет: "${feedback ?? 'Вопрос решён'}"`
    : `[WEB] ❌ Клиент закрыл тикет без решения`;

  await desk.api.sendMessage(desk.groupId, message, {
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

/** Откуда пришёл посетитель виджета: страница, город и адрес IP */
export interface InitSessionSource {
  url?: string | undefined;
  city?: string | undefined;
  ip?: string | undefined;
}

/**
 * Initialize or resume a web chat session in the project of the widget key.
 * A session of another project is not resumed and not replaced: the session of
 * one site cannot be continued with the key of another.
 */
export async function initSession(
  sessionId: string,
  projectId: number,
  source: InitSessionSource = {}
): Promise<InitSessionResult> {
  const { url: sourceUrl, city: sourceCity, ip: sourceIp } = source;
  let user = await userRepository.findByWebSessionId(sessionId);
  const isNewSession = user === null;

  if (user && user.projectId !== projectId) {
    throw new Error(SESSION_OF_OTHER_PROJECT);
  }

  if (!user) {
    user = await userRepository.createWebUser({
      projectId,
      webSessionId: sessionId,
      sourceUrl,
      sourceCity,
      sourceIp,
    });
    logger.info({ userId: user.id, sessionId, projectId }, 'Created new web chat user');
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
  options: {
    limit?: number | undefined;
    before?: string | undefined;
    after?: string | undefined;
  } = {}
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
    messages: resultMessages.map((msg) => mapMessageToChat(msg, user.projectId)),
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
export async function sendMessage(
  sessionId: string,
  text: string,
  replyTo?: string
): Promise<ChatMessage> {
  const user = await requireWebUser(sessionId);
  const replyTarget = await findReplyTarget(replyTo, user.id);

  const message = await acceptWebMessage(user, sessionId, {
    channel: 'WEB',
    text,
    replyTo: replyTarget,
  });

  logger.info({ userId: user.id, messageId: message.id }, 'Web message sent to topic');

  return mapMessageToChat(message, user.projectId);
}

/**
 * Generate link for migrating to Telegram
 */
export async function linkTelegram(sessionId: string): Promise<LinkTelegramResult> {
  const user = await requireWebUser(sessionId);

  // Ссылку примет только бот проекта посетителя (processLinkToken) — на него и ведём
  const botUsername = getProjectBot(user.projectId)?.botInfo.username;
  if (!botUsername) {
    logger.warn(
      { projectId: user.projectId, userId: user.id },
      'Project bot is not running, Telegram link not created'
    );
    throw new Error(PROJECT_BOT_NOT_RUNNING);
  }

  const linkToken = await webLinkTokenRepository.create(user.id);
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

  // Без стола обращение всё равно закрывается, как «вопрос решён» в личке:
  // карточку и тему обновить негде
  const desk = getSupportDesk(user.projectId);
  const result = await autoChangeStatus(desk, user, 'CLIENT_RESOLVED');
  if (!result.changed) {
    throw new Error('Failed to close ticket');
  }

  if (user.topicId) {
    if (desk === null) {
      logger.warn(
        { projectId: user.projectId, userId: user.id },
        'Project support desk unavailable, web close note not sent'
      );
    } else {
      await notifyTopicAboutClose(desk, user.topicId, resolved, feedback);
    }
  }

  logger.info({ userId: user.id, resolved, feedback }, 'Web ticket closed');

  return {
    ticketId: user.id,
    status: 'CLOSED',
    closedAt: new Date().toISOString(),
  };
}

/** Аккаунт Telegram, который открыл ссылку привязки */
export interface TelegramAccount {
  tgUserId: bigint;
  tgUsername: string | null;
  tgFirstName: string;
}

/**
 * Привязать аккаунт Telegram к посетителю виджета по ссылке из /start.
 * botProjectId — проект бота, в котором открыли ссылку. Посетитель другого
 * проекта — ссылка недействительна для этого бота: null и предупреждение, ссылка
 * не гасится (её ещё можно открыть в боте своего проекта).
 */
export async function processLinkToken(
  token: string,
  botProjectId: number,
  account: TelegramAccount
): Promise<User | null> {
  const { tgUserId, tgUsername, tgFirstName } = account;
  const linkToken = await webLinkTokenRepository.findValidByToken(token);
  if (!linkToken) {
    return null;
  }

  const visitor = await userRepository.findById(linkToken.userId);
  if (!visitor) {
    return null;
  }
  if (visitor.projectId !== botProjectId) {
    logger.warn(
      { botProjectId, visitorProjectId: visitor.projectId, userId: visitor.id },
      'Link token opened in a bot of another project'
    );
    return null;
  }

  if (!(await webLinkTokenRepository.consume(linkToken.id))) {
    logger.warn(
      { linkTokenId: linkToken.id, userId: visitor.id },
      'Ссылка привязки Telegram уже использована или просрочена'
    );
    return null;
  }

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

  logger.info(
    { userId: user.id, messageId: message.id, fileName, category },
    'Web file sent to topic'
  );

  return {
    messageId: message.id,
    type: category,
    fileName,
    fileSize: fileBuffer.length,
    mimeType,
    timestamp: message.createdAt.toISOString(),
  };
}
