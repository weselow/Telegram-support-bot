import type {
  Prisma,
  MessageMap,
  MessageDirection,
  MessageChannel,
  MediaType,
  DeliveryStatus,
} from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface CreateMessageMapData {
  userId: string;
  dmMessageId: number;
  /** Нет — сообщение не показано в теме (отказ Telegram, отметка FAILED) */
  topicMessageId?: number | undefined;
  direction: MessageDirection;
  channel: MessageChannel;
  text: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
  /** Отметка доставки; не задана — NULL, как у записей до её появления */
  deliveryStatus?: DeliveryStatus | undefined;
  deliveryError?: string | null | undefined;
}

export interface CreateWebMessageData {
  userId: string;
  topicMessageId?: number | undefined;
  direction: MessageDirection;
  channel: MessageChannel;
  text: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
  deliveryStatus?: DeliveryStatus | undefined;
  deliveryError?: string | null | undefined;
  /** Когда сообщение стало «доставляется»; только для показа срока */
  deliveryStartedAt?: Date | undefined;
}

/** Заметка сотрудника для своих (// или #internal): посетителю не уходит никогда */
export interface CreateInternalNoteData {
  userId: string;
  topicMessageId: number;
  text: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
  authorTgUserId: bigint;
  authorName: string | null;
}

/**
 * Исход доставки, записанный в историю: состояние, причина отказа (null — отказов не было)
 * и номер сообщения, который выдал Telegram, когда сообщение показали в теме
 */
export interface DeliveryOutcomeData {
  deliveryStatus: DeliveryStatus;
  deliveryError: string | null;
  topicMessageId?: number | undefined;
}

export interface GetHistoryOptions {
  limit?: number | undefined;
  before?: string | undefined;
  after?: string | undefined;
}

export const messageRepository = {
  async create(data: CreateMessageMapData): Promise<MessageMap> {
    return prisma.messageMap.create({
      data: {
        userId: data.userId,
        dmMessageId: data.dmMessageId,
        topicMessageId: data.topicMessageId ?? null,
        direction: data.direction,
        channel: data.channel,
        text: data.text,
        mediaFileId: data.mediaFileId ?? null,
        mediaType: data.mediaType ?? null,
        mediaDuration: data.mediaDuration ?? null,
        deliveryStatus: data.deliveryStatus ?? null,
        deliveryError: data.deliveryError ?? null,
      },
    });
  },

  async findByDmMessageId(userId: string, dmMessageId: number): Promise<MessageMap | null> {
    return prisma.messageMap.findUnique({
      where: {
        userId_dmMessageId: {
          userId,
          dmMessageId,
        },
      },
    });
  },

  /** Дописать номер сообщения в личке в запись, созданную до отправки */
  async updateDmMessageId(id: string, dmMessageId: number): Promise<MessageMap> {
    return prisma.messageMap.update({
      where: { id },
      data: { dmMessageId },
    });
  },

  /** Записать исход доставки: состояние, причину отказа и номер в теме, если он появился */
  async recordDelivery(id: string, outcome: DeliveryOutcomeData): Promise<MessageMap> {
    return prisma.messageMap.update({
      where: { id },
      data: {
        deliveryStatus: outcome.deliveryStatus,
        deliveryError: outcome.deliveryError,
        ...(outcome.topicMessageId !== undefined && { topicMessageId: outcome.topicMessageId }),
      },
    });
  },

  /** Удалить запись ответа, который нечего показать ни в одном канале посетителя */
  async deleteById(id: string): Promise<void> {
    await prisma.messageMap.delete({ where: { id } });
  },

  /**
   * Взять недоставленное сообщение на повторную отправку: «не доставлено» → «доставляется»
   * одним запросом. false — сообщение уже доставлено или его отправляет кто-то другой:
   * так два одновременных повтора не отправят его дважды.
   */
  async claimForResend(id: string): Promise<boolean> {
    const { count } = await prisma.messageMap.updateMany({
      where: { id, deliveryStatus: 'FAILED' },
      data: { deliveryStatus: 'PENDING', deliveryError: null, deliveryStartedAt: new Date() },
    });
    return count === 1;
  },

  /**
   * Запись по сообщению в теме — для ответа и правки у посетителя.
   * Заметка для своих не находится: иначе её правка или ответ на неё ушли бы посетителю.
   */
  async findByTopicMessageId(userId: string, topicMessageId: number): Promise<MessageMap | null> {
    return prisma.messageMap.findUnique({
      where: {
        userId_topicMessageId: {
          userId,
          topicMessageId,
        },
        isInternal: false,
      },
    });
  },

  // Web chat methods
  async createWebMessage(data: CreateWebMessageData): Promise<MessageMap> {
    return prisma.messageMap.create({
      data: {
        userId: data.userId,
        topicMessageId: data.topicMessageId ?? null,
        direction: data.direction,
        channel: data.channel,
        text: data.text,
        mediaFileId: data.mediaFileId ?? null,
        mediaType: data.mediaType ?? null,
        mediaDuration: data.mediaDuration ?? null,
        deliveryStatus: data.deliveryStatus ?? null,
        deliveryError: data.deliveryError ?? null,
        deliveryStartedAt: data.deliveryStartedAt ?? null,
      },
    });
  },

  /** Сохранить заметку для своих: в переписке кабинета видна, посетителю и в его историю не идёт */
  async createInternalNote(data: CreateInternalNoteData): Promise<MessageMap> {
    return prisma.messageMap.create({
      data: {
        userId: data.userId,
        topicMessageId: data.topicMessageId,
        direction: 'SUPPORT_TO_USER',
        channel: 'TELEGRAM',
        text: data.text,
        mediaFileId: data.mediaFileId ?? null,
        mediaType: data.mediaType ?? null,
        mediaDuration: data.mediaDuration ?? null,
        isInternal: true,
        authorTgUserId: data.authorTgUserId,
        authorName: data.authorName,
      },
    });
  },

  /** Заметка для своих по сообщению в теме — для правки её текста */
  async findInternalNoteByTopicMessageId(
    userId: string,
    topicMessageId: number
  ): Promise<MessageMap | null> {
    return prisma.messageMap.findFirst({ where: { userId, topicMessageId, isInternal: true } });
  },

  /** Заменить текст заметки после правки в теме */
  async updateInternalNoteText(id: string, text: string): Promise<MessageMap> {
    return prisma.messageMap.update({ where: { id }, data: { text } });
  },

  /**
   * История переписки для посетителя. Заметки для своих в неё не попадают никогда,
   * недоставленные сообщения (FAILED) обеих сторон — тоже: ответ, который посетитель не
   * получил, и его собственное сообщение, которое сотрудники не увидели (об отказе текста
   * виджет пока не сообщает — Telegram-support-bot-777). Покажутся после удачной повторной отправки. Записи без
   * отметки (NULL) сделаны до её появления — их видно.
   */
  async getHistory(userId: string, options: GetHistoryOptions = {}): Promise<MessageMap[]> {
    const { limit = 50, before, after } = options;

    const where: Prisma.MessageMapWhereInput = {
      userId,
      isInternal: false,
      OR: [{ deliveryStatus: null }, { deliveryStatus: { not: 'FAILED' } }],
    };

    if (before) {
      where.id = { lt: before };
    } else if (after) {
      where.id = { gt: after };
    }

    return prisma.messageMap.findMany({
      where,
      orderBy: { createdAt: after ? 'asc' : 'desc' },
      take: Math.min(limit, 100),
    });
  },

  /**
   * Переписка для владельца проекта: все записи обращения, заметки для своих и
   * недоставленные тоже, от старых к новым. Не для посетителя — см. getHistory.
   * Длиннее limit — берутся последние limit записей.
   */
  async findAdminHistory(userId: string, limit: number): Promise<MessageMap[]> {
    const rows = await prisma.messageMap.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.reverse();
  },

  /**
   * Сколько у каждого из обращений сообщений «не доставлено» и «доставляется».
   * Обращения без таких сообщений в ответе нет.
   */
  async countUndeliveredByUsers(
    userIds: string[]
  ): Promise<Map<string, { failed: number; pending: number }>> {
    const result = new Map<string, { failed: number; pending: number }>();
    if (userIds.length === 0) {
      return result;
    }
    const rows = await prisma.messageMap.groupBy({
      by: ['userId', 'deliveryStatus'],
      where: { userId: { in: userIds }, deliveryStatus: { in: ['FAILED', 'PENDING'] } },
      _count: { _all: true },
    });
    for (const row of rows) {
      const counts = result.get(row.userId) ?? { failed: 0, pending: 0 };
      if (row.deliveryStatus === 'FAILED') {
        counts.failed = row._count._all;
      } else {
        counts.pending = row._count._all;
      }
      result.set(row.userId, counts);
    }
    return result;
  },

  /** Сколько сообщений проекта не доставлено */
  async countFailedInProject(projectId: number): Promise<number> {
    return prisma.messageMap.count({ where: { deliveryStatus: 'FAILED', user: { projectId } } });
  },

  /** Только отказы посетителей с момента поломки, не старше суток. Ответы сотрудников не повторяем. */
  async findResendCandidates(
    projectId: number,
    brokenAt: Date,
    now = new Date()
  ): Promise<{ id: string }[]> {
    const since = new Date(Math.max(brokenAt.getTime(), now.getTime() - 24 * 60 * 60 * 1000));
    return prisma.messageMap.findMany({
      where: {
        user: { projectId },
        direction: 'USER_TO_SUPPORT',
        deliveryStatus: 'FAILED',
        isInternal: false,
        createdAt: { gte: since },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
  },

  /**
   * Итог доставки сообщений посетителя с сайта (веб-чат) в группу: первое
   * доставленное; нет — последнее недоставленное; нет и его — null.
   */
  async findFirstWebVisitorDelivery(
    projectId: number
  ): Promise<{ deliveryStatus: 'DELIVERED' | 'FAILED'; deliveryError: string | null } | null> {
    const where = { direction: 'USER_TO_SUPPORT', channel: 'WEB', user: { projectId } } as const;
    const select = { deliveryError: true } as const;
    const delivered = await prisma.messageMap.findFirst({
      where: { ...where, deliveryStatus: 'DELIVERED' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select,
    });
    if (delivered) {
      return { deliveryStatus: 'DELIVERED', deliveryError: null };
    }
    const failed = await prisma.messageMap.findFirst({
      where: { ...where, deliveryStatus: 'FAILED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select,
    });
    return failed ? { deliveryStatus: 'FAILED', deliveryError: failed.deliveryError } : null;
  },

  /**
   * Сообщение с вложением, которое видит посетитель: обращение проекта, не
   * заметка для своих — её файл посетителю не отдаётся. Сессию проверила
   * подпись адреса: подписанную ссылку сервер выдаёт только владельцу сессии.
   */
  async findByMediaFileIdForVisitor(
    mediaFileId: string,
    projectId: number
  ): Promise<MessageMap | null> {
    return prisma.messageMap.findFirst({
      where: { mediaFileId, isInternal: false, user: { projectId } },
    });
  },

  /** Сообщение с вложением в любом обращении проекта, заметки тоже — для владельца проекта */
  async findByMediaFileIdInProject(
    mediaFileId: string,
    projectId: number
  ): Promise<MessageMap | null> {
    return prisma.messageMap.findFirst({
      where: { mediaFileId, user: { projectId } },
    });
  },

  async findById(id: string): Promise<MessageMap | null> {
    return prisma.messageMap.findUnique({
      where: { id },
    });
  },
};
