import { randomBytes } from 'node:crypto';
import type { Prisma, Project } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Случайных байт в публичном ключе: 16 байт — 32 шестнадцатеричных знака */
const PUBLIC_KEY_BYTES = 16;

export interface CreateProjectData {
  accountId: number;
  name: string;
  timezone?: string | null | undefined;
}

/**
 * Публичный ключ проекта для строки вставки виджета: 'pk_' и 32 шестнадцатеричных
 * знака. Тот же вид требует правило базы projects_public_key_format.
 */
export function generatePublicKey(): string {
  return `pk_${randomBytes(PUBLIC_KEY_BYTES).toString('hex')}`;
}

/** Что нужно кабинету к проекту: первый домен (по времени добавления) и связка с Telegram */
const LINKS_INCLUDE = {
  domains: {
    select: { domain: true },
    orderBy: [{ createdAt: 'asc' }, { domain: 'asc' }],
    take: 1,
  },
  telegramConnection: { select: { status: true, groupId: true, botUsername: true } },
} satisfies Prisma.ProjectInclude;

export type ProjectWithLinks = Prisma.ProjectGetPayload<{ include: typeof LINKS_INCLUDE }>;

export const projectRepository = {
  async findById(id: number): Promise<Project | null> {
    return prisma.project.findUnique({ where: { id } });
  },

  async findByPublicKey(publicKey: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { publicKey } });
  },

  async findByAccountId(accountId: number): Promise<Project[]> {
    return prisma.project.findMany({ where: { accountId }, orderBy: { id: 'asc' } });
  },

  async create(data: CreateProjectData): Promise<Project> {
    return prisma.project.create({
      data: {
        accountId: data.accountId,
        name: data.name,
        publicKey: generatePublicKey(),
        timezone: data.timezone ?? null,
      },
    });
  },

  /** Проекты аккаунта с первым доменом и связкой, по порядку создания */
  async findWithLinksByAccountId(accountId: number): Promise<ProjectWithLinks[]> {
    return prisma.project.findMany({
      where: { accountId },
      include: LINKS_INCLUDE,
      orderBy: { id: 'asc' },
    });
  },

  async findWithLinksById(id: number): Promise<ProjectWithLinks | null> {
    return prisma.project.findUnique({ where: { id }, include: LINKS_INCLUDE });
  },

  /**
   * Создать проект, если аккаунт не выбрал свой предел; null — предел достигнут.
   * Строка аккаунта блокируется (FOR UPDATE) до конца транзакции: два
   * одновременных создания идут по очереди, и второе видит проект первого.
   * Предел считается по заблокированной строке — свежее значение project_limit.
   */
  async createWithinLimit(
    data: CreateProjectData,
    limitOf: (account: { projectLimit: number | null }) => number
  ): Promise<Project | null> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ project_limit: number | null }[]>`
        SELECT project_limit FROM accounts WHERE id = ${data.accountId} FOR UPDATE`;
      const account = rows[0];
      if (!account) {
        throw new Error(`Account ${String(data.accountId)} not found`);
      }
      const used = await tx.project.count({ where: { accountId: data.accountId } });
      if (used >= limitOf({ projectLimit: account.project_limit })) {
        return null;
      }
      return tx.project.create({
        data: {
          accountId: data.accountId,
          name: data.name,
          publicKey: generatePublicKey(),
          timezone: data.timezone ?? null,
        },
      });
    });
  },

  /**
   * Удалить проект; каскад базы уносит обращения, переписку, журнал, домены и
   * связку с ботом. Возвращает число удалённых обращений; null — проекта уже нет.
   */
  async deleteWithTickets(id: number): Promise<number | null> {
    const [users, deleted] = await prisma.$transaction([
      prisma.user.count({ where: { projectId: id } }),
      prisma.project.deleteMany({ where: { id } }),
    ]);
    return deleted.count === 0 ? null : users;
  },

  /** true — принимать обращения с любых сайтов, без проверки домена */
  async updateAllowAnyOrigin(id: number, allowAnyOrigin: boolean): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { allowAnyOrigin } });
  },

  /** Вид виджета: заменяет сохранённые настройки целиком */
  async updateWidgetSettings(id: number, widgetSettings: Prisma.InputJsonObject): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { widgetSettings } });
  },

  /** null — вернуть часовой пояс сервиса по умолчанию */
  async updateTimezone(id: number, timezone: string | null): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { timezone } });
  },
};
