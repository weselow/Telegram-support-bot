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

/** Отбор лидов: все, новые (не отмечены) или обработанные */
export type LeadState = 'all' | 'new' | 'handled';

export interface LeadFilter {
  /** Поиск по имени, имени в Telegram и телефону; пустая строка — без поиска */
  search: string;
  state: LeadState;
}

/** Лид с текстом его первого сообщения в чат */
export type LeadRow = User & { messages: { text: string | null }[] };

export interface LeadPage {
  rows: LeadRow[];
  total: number;
}

/** Лид — посетитель проекта с телефоном или Telegram */
const HAS_CONTACT: Prisma.UserWhereInput = {
  OR: [{ phone: { not: null } }, { tgUserId: { not: null } }],
};

/** Условие отбора лидов; projectId — только из проверенного проекта */
function leadWhere(projectId: number, filter: LeadFilter): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [HAS_CONTACT];
  if (filter.state === 'new') {
    and.push({ leadHandledAt: null });
  } else if (filter.state === 'handled') {
    and.push({ leadHandledAt: { not: null } });
  }
  if (filter.search !== '') {
    const contains = { contains: filter.search, mode: 'insensitive' as const };
    const match: Prisma.UserWhereInput[] = [
      { tgFirstName: contains },
      { tgUsername: contains },
      { phone: contains },
    ];
    const digits = filter.search.replace(/\D/g, '');
    if (digits.length >= 3 && digits !== filter.search) {
      match.push({ phone: { contains: digits } });
    }
    and.push({ OR: match });
  }
  return { projectId, AND: and };
}

/** Свежие контакты сверху; у лида без времени контакта (старые записи) — по времени появления */
const LEAD_ORDER: Prisma.UserOrderByWithRelationInput[] = [
  { contactReceivedAt: { sort: 'desc', nulls: 'last' } },
  { createdAt: 'desc' },
  { id: 'asc' },
];

/** Первое сообщение посетителя — без заметок сотрудников и ответов */
const FIRST_MESSAGE = {
  messages: {
    where: { direction: 'USER_TO_SUPPORT' as const, isInternal: false, text: { not: null } },
    orderBy: { createdAt: 'asc' as const },
    take: 1,
    select: { text: true },
  },
};

/** Отбор обращений: состояние, поиск и «только недоставленные» */
export interface TicketFilter {
  /** Поиск по имени, имени в Telegram, телефону и словам из сообщений; пустая строка — без поиска */
  search: string;
  status: TicketStatus | 'all';
  /** Только те, где есть сообщение с отметкой «не доставлено» */
  undeliveredOnly: boolean;
}

/** Обращение в списке: первое сообщение посетителя и число сообщений без заметок для своих */
export type TicketRow = User & {
  messages: { text: string | null }[];
  _count: { messages: number };
};

export interface TicketPage {
  rows: TicketRow[];
  total: number;
}

/** Свежие обращения сверху */
const TICKET_ORDER: Prisma.UserOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'asc' }];

/** Условие отбора обращений; projectId — только из проверенного проекта */
function ticketWhere(projectId: number, filter: TicketFilter): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [];
  if (filter.status !== 'all') {
    and.push({ status: filter.status });
  }
  if (filter.undeliveredOnly) {
    and.push({ messages: { some: { deliveryStatus: 'FAILED' } } });
  }
  if (filter.search !== '') {
    const contains = { contains: filter.search, mode: 'insensitive' as const };
    const match: Prisma.UserWhereInput[] = [
      { tgFirstName: contains },
      { tgUsername: contains },
      { phone: contains },
      { messages: { some: { isInternal: false, text: contains } } },
    ];
    const digits = filter.search.replace(/\D/g, '');
    if (digits.length >= 3 && digits !== filter.search) {
      match.push({ phone: { contains: digits } });
    }
    and.push({ OR: match });
  }
  return { projectId, AND: and };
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
  /** Сброс тем проекта; прежние номера нужны для отмены таймеров. */
  async clearTopics(projectId: number): Promise<{ id: string; topicId: number | null }[]> {
    return prisma.$transaction(async (tx) => {
      const topics = await tx.user.findMany({
        where: { projectId, topicId: { not: null } },
        select: { id: true, topicId: true },
      });
      await tx.user.updateMany({
        where: { projectId },
        data: { topicId: null, cardMessageId: null },
      });
      return topics;
    });
  },

  /** Страница лидов проекта по отбору и общее число подходящих */
  async findLeadPage(
    projectId: number,
    filter: LeadFilter,
    page: { skip: number; take: number }
  ): Promise<LeadPage> {
    const where = leadWhere(projectId, filter);
    const [rows, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        orderBy: LEAD_ORDER,
        skip: page.skip,
        take: page.take,
        include: FIRST_MESSAGE,
      }),
      prisma.user.count({ where }),
    ]);
    return { rows, total };
  },

  /** Страница обращений проекта по отбору, свежие сверху, и общее число подходящих */
  async findTicketPage(
    projectId: number,
    filter: TicketFilter,
    page: { skip: number; take: number }
  ): Promise<TicketPage> {
    const where = ticketWhere(projectId, filter);
    const [rows, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        orderBy: TICKET_ORDER,
        skip: page.skip,
        take: page.take,
        include: {
          ...FIRST_MESSAGE,
          _count: { select: { messages: { where: { isInternal: false } } } },
        },
      }),
      prisma.user.count({ where }),
    ]);
    return { rows, total };
  },

  /** Обращение проекта по номеру; чужое или несуществующее — null (проект проверяется парой) */
  async findTicketInProject(projectId: number, id: string): Promise<User | null> {
    return prisma.user.findFirst({ where: { id, projectId } });
  },

  /** Лиды проекта по отбору для выгрузки, не больше limit */
  async findLeadsForExport(projectId: number, filter: LeadFilter, limit: number): Promise<LeadRow[]> {
    return prisma.user.findMany({
      where: leadWhere(projectId, filter),
      orderBy: LEAD_ORDER,
      take: limit,
      include: FIRST_MESSAGE,
    });
  },

  /**
   * Отметить лид обработанным (handledAt — время) или снять отметку (null).
   * Чужой проект, посетитель без контактов или нет такого — false, ничего не меняется.
   */
  async setLeadHandled(projectId: number, id: string, handledAt: Date | null): Promise<boolean> {
    const { count } = await prisma.user.updateMany({
      where: { id, projectId, ...HAS_CONTACT },
      data: { leadHandledAt: handledAt },
    });
    return count > 0;
  },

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
