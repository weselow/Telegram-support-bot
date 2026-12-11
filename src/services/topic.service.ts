import { InlineKeyboard } from 'grammy';
import type { TicketStatus, User } from '../generated/prisma/client.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { acquireLock, releaseLock } from './lock.service.js';
import { startSlaTimers } from './sla.service.js';
import { getProjectSettings } from './project-settings.service.js';
import type { SupportDesk } from './support-desk.js';
import { defaultSettings } from '../config/settings.js';
import { captureError } from '../config/sentry.js';
import { logger } from '../utils/logger.js';
import { formatDateTime } from '../utils/datetime.js';
import { toDisplayUrl } from '../utils/display-url.js';
import { escapeHtml } from '../utils/telegram-html.js';
import { STATUS_LABELS_WITH_EMOJI } from '../constants/status.js';

function buildStatusKeyboard(userId: string, currentStatus: TicketStatus): InlineKeyboard {
  const keyboard = new InlineKeyboard();

  if (currentStatus !== 'IN_PROGRESS') {
    keyboard.text('🔧 В работу', `status:IN_PROGRESS:${userId}`);
  }
  if (currentStatus !== 'WAITING_CLIENT') {
    keyboard.text('⏳ Ждём клиента', `status:WAITING_CLIENT:${userId}`);
  }
  if (currentStatus !== 'CLOSED') {
    keyboard.text('✅ Закрыть', `status:CLOSED:${userId}`);
  }

  return keyboard;
}

/** Посетитель без имени: виджет не спрашивает, как его зовут */
const NAMELESS_VISITOR = 'Web User';

/** Кто обратился — так, как его видят сотрудники, без привязки к каналу */
export interface VisitorCardInfo {
  /** Имя для показа */
  displayName: string;
  /** Имя пользователя в мессенджере, без @ */
  username?: string | undefined;
}

interface TicketCardData {
  visitor: VisitorCardInfo;
  phone?: string | undefined;
  sourceUrl?: string | undefined;
  sourceCity?: string | undefined;
  sourceIp?: string | undefined;
  status: TicketStatus;
  createdAt: Date;
  /** Часовой пояс проекта (IANA), в котором печатается время создания */
  timeZone: string;
}

function getVisitorCardInfo(visitor: Pick<User, 'tgFirstName' | 'tgUsername'>): VisitorCardInfo {
  return {
    displayName: visitor.tgFirstName ?? NAMELESS_VISITOR,
    username: visitor.tgUsername ?? undefined,
  };
}

function formatCardText(data: TicketCardData): string {
  const { username } = data.visitor;
  const usernameLine = username ? `\n👤 Username: @${escapeHtml(username)}` : '';
  const phoneLine = data.phone ? `\n📱 Телефон: ${escapeHtml(data.phone)}` : '';
  // The browser reports the page address in ascii, so a cyrillic domain and a
  // cyrillic path would reach the card as gibberish — see toDisplayUrl
  const sourceLine = data.sourceUrl
    ? `\n🔗 Источник: ${escapeHtml(toDisplayUrl(data.sourceUrl))}`
    : '';

  // Combine IP and city: "🌐 IP: 95.67.12.34 (Саратов)" or just IP if no city
  let ipLine = '';
  if (data.sourceIp) {
    const cityPart = data.sourceCity ? ` (${escapeHtml(data.sourceCity)})` : '';
    ipLine = `\n🌐 IP: <code>${escapeHtml(data.sourceIp)}</code>${cityPart}`;
  }

  return (
    `📋 <b>Тикет</b>\n\n` +
    `👤 Пользователь: ${escapeHtml(data.visitor.displayName)}` +
    usernameLine +
    phoneLine +
    sourceLine +
    ipLine +
    `\n📅 Создан: ${formatDateTime(data.createdAt, data.timeZone)}\n\n` +
    `Статус: ${STATUS_LABELS_WITH_EMOJI[data.status]}`
  );
}

export interface SendTicketCardOptions {
  sourceUrl?: string | undefined;
  sourceCity?: string | undefined;
  sourceIp?: string | undefined;
}

export async function sendTicketCard(
  desk: SupportDesk,
  topicId: number,
  userId: string,
  visitor: VisitorCardInfo,
  timeZone: string,
  options?: SendTicketCardOptions
): Promise<number> {
  const cardData: TicketCardData = {
    visitor,
    sourceUrl: options?.sourceUrl,
    sourceCity: options?.sourceCity,
    sourceIp: options?.sourceIp,
    status: 'NEW',
    createdAt: new Date(),
    timeZone,
  };

  const cardText = formatCardText(cardData);
  const keyboard = buildStatusKeyboard(userId, 'NEW');

  const message = await desk.api.sendMessage(desk.groupId, cardText, {
    message_thread_id: topicId,
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });

  try {
    await desk.api.pinChatMessage(desk.groupId, message.message_id);
  } catch (error) {
    logger.warn({ projectId: desk.projectId, topicId, error }, 'Failed to pin ticket card');
  }

  return message.message_id;
}

/**
 * Показать на карточке новый статус. Всё остальное берётся из записи посетителя —
 * одно место для смены статуса кнопкой, автоматической смены и автозакрытия.
 */
export async function updateTicketCard(
  desk: SupportDesk,
  messageId: number,
  visitor: User,
  status: TicketStatus
): Promise<void> {
  const { timezone } = await getProjectSettings(visitor.projectId);
  const cardText = formatCardText({
    visitor: getVisitorCardInfo(visitor),
    phone: visitor.phone ?? undefined,
    sourceUrl: visitor.sourceUrl ?? undefined,
    sourceCity: visitor.sourceCity ?? undefined,
    sourceIp: visitor.sourceIp ?? undefined,
    status,
    createdAt: visitor.createdAt,
    timeZone: timezone,
  });
  const keyboard = buildStatusKeyboard(visitor.id, status);

  await desk.api.editMessageText(desk.groupId, messageId, cardText, {
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });
}

export interface OpenSupportTicketOptions {
  /** Кто открывает обращение; по нему блокировка не даёт открыть его дважды */
  visitorKey: string;
  /** Название темы задаёт канал: «Имя (номер)» в личке, «Web: …» в виджете */
  topicName: string;
  card?: SendTicketCardOptions | undefined;
  /** Перечитать посетителя под блокировкой: тема уже есть — вторую не создавать */
  findVisitor: () => Promise<User | null>;
  /** Запомнить номер темы. Личка здесь заводит посетителя, виджет дописывает номер */
  saveTopic: (topicId: number) => Promise<User>;
}

export interface OpenSupportTicketResult {
  visitor: User;
  topicId: number;
  /** false — тему уже открыл параллельный запрос того же посетителя */
  created: boolean;
}

/** Единый ключ блокировки темы для всех каналов посетителя. */
export function topicLockKey(visitor: Pick<User, 'id' | 'tgUserId'>): string {
  return visitor.tgUserId !== null ? `tg:${String(visitor.tgUserId)}` : visitor.id;
}

/** Восстановить тему существующего посетителя без приветствия в его канале. */
export function openTopicForVisitor(
  desk: SupportDesk,
  visitor: User
): Promise<OpenSupportTicketResult> {
  return openSupportTicket(desk, {
    visitorKey: topicLockKey(visitor),
    topicName:
      visitor.tgUserId !== null
        ? `${visitor.tgFirstName ?? ''} (${String(visitor.tgUserId)})`
        : `Web: ${visitor.webSessionId?.slice(0, 8) ?? ''}`,
    card: {
      sourceUrl: visitor.sourceUrl ?? undefined,
      sourceCity: visitor.sourceCity ?? undefined,
      sourceIp: visitor.sourceIp ?? undefined,
    },
    findVisitor: () => userRepository.findById(visitor.id),
    saveTopic: (topicId) => userRepository.updateTopicId(visitor.id, topicId),
  });
}

/**
 * Часовой пояс для времени на карточке. Он нужен только для показа, а тема уже создана:
 * сбой чтения проекта не должен оставить её без карточки и таймеров, поэтому берётся зона
 * по умолчанию.
 */
async function getCardTimeZone(projectId: number): Promise<string> {
  try {
    return (await getProjectSettings(projectId)).timezone;
  } catch (error) {
    logger.warn({ error, projectId }, 'Cannot read project time zone, default one used for card');
    captureError(error, { action: 'openSupportTicket.cardTimeZone', projectId });
    return defaultSettings.timezone;
  }
}

/** Тема, карточка с запомненным номером и таймеры SLA — без блокировки */
async function createSupportTicket(
  desk: SupportDesk,
  options: OpenSupportTicketOptions
): Promise<OpenSupportTicketResult> {
  const startedAt = Date.now();
  const { visitorKey, topicName } = options;
  logger.info({ projectId: desk.projectId, visitorKey, topicName }, 'Creating forum topic');

  const topic = await desk.api.createForumTopic(desk.groupId, topicName);
  const topicId = topic.message_thread_id;
  const saved = await options.saveTopic(topicId);

  const timezone = await getCardTimeZone(saved.projectId);
  const cardMessageId = await sendTicketCard(
    desk,
    topicId,
    saved.id,
    getVisitorCardInfo(saved),
    timezone,
    options.card
  );
  const visitor = await userRepository.updateCardMessageId(saved.id, cardMessageId);
  await startSlaTimers(visitor.id, topicId);

  logger.info(
    { visitorKey, userId: visitor.id, topicId, cardMessageId, duration_ms: Date.now() - startedAt },
    'Support ticket opened'
  );
  return { visitor, topicId, created: true };
}

/**
 * Открыть обращение у сотрудников: тема, карточка, номера темы и карточки в записи
 * посетителя, таймеры SLA. Одно место для лички и виджета.
 *
 * Сообщение и файл одного посетителя могут прийти разом, поэтому открытие идёт под
 * блокировкой и посетитель перечитывается: тему мог уже открыть параллельный запрос.
 * Без блокировки (Redis недоступен) перечитывание всё равно снимает почти всю гонку.
 * Ошибки не глушатся: каждый вызывающий отвечает посетителю по-своему.
 */
export async function openSupportTicket(
  desk: SupportDesk,
  options: OpenSupportTicketOptions
): Promise<OpenSupportTicketResult> {
  const lockKey = `topic:${options.visitorKey}`;
  const lockToken = await acquireLock(lockKey);

  try {
    const existing = await options.findVisitor();
    if (existing?.topicId) {
      logger.info(
        { visitorKey: options.visitorKey, topicId: existing.topicId },
        'Topic already created by a parallel request'
      );
      return { visitor: existing, topicId: existing.topicId, created: false };
    }

    return await createSupportTicket(desk, options);
  } finally {
    if (lockToken) {
      await releaseLock(lockKey, lockToken);
    }
  }
}
