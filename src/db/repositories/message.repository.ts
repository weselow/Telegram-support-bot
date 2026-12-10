import type {
  Prisma,
  MessageMap,
  MessageDirection,
  MessageChannel,
  MediaType,
} from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface CreateMessageMapData {
  userId: string;
  dmMessageId: number;
  topicMessageId: number;
  direction: MessageDirection;
  channel: MessageChannel;
  text: string;
  mediaFileId?: string | undefined;
  mediaType?: MediaType | undefined;
  mediaDuration?: number | undefined;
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
        topicMessageId: data.topicMessageId,
        direction: data.direction,
        channel: data.channel,
        text: data.text,
        mediaFileId: data.mediaFileId ?? null,
        mediaType: data.mediaType ?? null,
        mediaDuration: data.mediaDuration ?? null,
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

  /** Удалить запись ответа, который не получил ни один канал */
  async deleteById(id: string): Promise<void> {
    await prisma.messageMap.delete({
      where: { id },
    });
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
      },
    });
  },

  /** История переписки для посетителя. Заметки для своих в неё не попадают никогда. */
  async getHistory(userId: string, options: GetHistoryOptions = {}): Promise<MessageMap[]> {
    const { limit = 50, before, after } = options;

    const where: Prisma.MessageMapWhereInput = { userId, isInternal: false };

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
