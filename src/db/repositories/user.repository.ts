import type { Prisma, User, TicketStatus } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface CreateUserData {
  projectId: number;
  tgUserId: bigint;
  tgUsername: string | null;
  tgFirstName: string;
  topicId: number;
  sourceUrl?: string | undefined;
  sourceCity?: string | undefined;
}

export interface CreateWebUserData {
  projectId: number;
  webSessionId: string;
  sourceUrl?: string | undefined;
  sourceCity?: string | undefined;
  sourceIp?: string | undefined;
}

/**
 * Обновить посетителя, у которого появился контакт (телефон или Telegram).
 * Время появления контакта пишется только первый раз — повторный контакт его не сдвигает.
 */
async function updateWithContact(id: string, data: Prisma.UserUpdateInput): Promise<User> {
  const [, user] = await prisma.$transaction([
    prisma.user.updateMany({
      where: { id, contactReceivedAt: null },
      data: { contactReceivedAt: new Date() },
    }),
    prisma.user.update({ where: { id }, data }),
  ]);
  return user;
}

export const userRepository = {
  /**
   * Открытые обращения (не CLOSED) по проектам — одним запросом с группировкой.
   * Проекта без открытых обращений в ответе нет.
   */
  async countOpenByProject(projectIds: number[]): Promise<Map<number, number>> {
    if (projectIds.length === 0) {
      return new Map();
    }
    const rows = await prisma.user.groupBy({
      by: ['projectId'],
      where: { projectId: { in: projectIds }, status: { not: 'CLOSED' } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.projectId, row._count._all]));
  },

  async findByTgUserId(projectId: number, tgUserId: bigint): Promise<User | null> {
    return prisma.user.findUnique({
      where: { projectId_tgUserId: { projectId, tgUserId } },
    });
  },

  async create(data: CreateUserData): Promise<User> {
    return prisma.user.create({
      data: {
        projectId: data.projectId,
        tgUserId: data.tgUserId,
        tgUsername: data.tgUsername,
        tgFirstName: data.tgFirstName,
        topicId: data.topicId,
        sourceUrl: data.sourceUrl ?? null,
        sourceCity: data.sourceCity ?? null,
        contactReceivedAt: new Date(),
      },
    });
  },

  async updateStatus(id: string, status: TicketStatus): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { status },
    });
  },

  async updateCardMessageId(id: string, cardMessageId: number): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { cardMessageId },
    });
  },

  async findById(id: string): Promise<User | null> {
    return prisma.user.findUnique({
      where: { id },
    });
  },

  async findByTopicId(projectId: number, topicId: number): Promise<User | null> {
    return prisma.user.findUnique({
      where: { projectId_topicId: { projectId, topicId } },
    });
  },

  async updatePhone(id: string, phone: string): Promise<User> {
    return updateWithContact(id, { phone });
  },

  async updateSourceUrl(id: string, sourceUrl: string): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { sourceUrl },
    });
  },

  // Web chat methods
  async findByWebSessionId(webSessionId: string): Promise<User | null> {
    return prisma.user.findUnique({
      where: { webSessionId },
    });
  },

  async createWebUser(data: CreateWebUserData): Promise<User> {
    return prisma.user.create({
      data: {
        projectId: data.projectId,
        webSessionId: data.webSessionId,
        sourceUrl: data.sourceUrl ?? null,
        sourceCity: data.sourceCity ?? null,
        sourceIp: data.sourceIp ?? null,
      },
    });
  },

  async linkTelegramAccount(
    userId: string,
    tgUserId: bigint,
    tgUsername: string | null,
    tgFirstName: string
  ): Promise<User> {
    return updateWithContact(userId, { tgUserId, tgUsername, tgFirstName });
  },

  async linkWebSession(userId: string, webSessionId: string): Promise<User> {
    return prisma.user.update({
      where: { id: userId },
      data: { webSessionId },
    });
  },

  async updateTopicId(id: string, topicId: number): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { topicId },
    });
  },
};
