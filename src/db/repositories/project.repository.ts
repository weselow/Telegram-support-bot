import { randomBytes } from 'node:crypto';
import type { Prisma, Project } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Случайных байт в публичном ключе: 16 байт — 32 шестнадцатеричных знака */
const PUBLIC_KEY_BYTES = 16;

export interface CreateProjectData {
  accountId: number;
  name: string;
  timezone?: string | null | undefined;
  /** Домены сайта в хранимом виде: нижний регистр, punycode */
  domains?: readonly string[] | undefined;
  /** Отметки шагов мастера подключения */
  wizardSteps?: Prisma.InputJsonValue | undefined;
}

/** Данные нового проекта для Prisma: ключ, домены и отметки мастера — если заданы */
function toCreateInput(data: CreateProjectData): Prisma.ProjectUncheckedCreateInput {
  return {
    accountId: data.accountId,
    name: data.name,
    publicKey: generatePublicKey(),
    timezone: data.timezone ?? null,
    ...(data.domains
      ? { domains: { create: data.domains.map((domain, position) => ({ domain, position })) } }
      : {}),
    ...(data.wizardSteps === undefined ? {} : { wizardSteps: data.wizardSteps }),
  };
}

/** Сроки, часовой пояс и старший проекта; null — значение по умолчанию */
export type TimingFields = Pick<
  Project,
  | 'slaFirstReminderMinutes'
  | 'slaSecondReminderMinutes'
  | 'slaEscalationMinutes'
  | 'autocloseDays'
  | 'timezone'
  | 'escalationTgUserId'
>;

/** Настройки сайта: название, домены в хранимом виде и необязательные отметки мастера */
export interface UpdateSiteData {
  name: string;
  domains: readonly string[];
  wizardSteps?: Prisma.InputJsonValue | undefined;
}

/**
 * Публичный ключ проекта для строки вставки виджета: 'pk_' и 32 шестнадцатеричных
 * знака. Тот же вид требует правило базы projects_public_key_format.
 */
export function generatePublicKey(): string {
  return `pk_${randomBytes(PUBLIC_KEY_BYTES).toString('hex')}`;
}

/** Что нужно кабинету к проекту: первый домен (введённый первым) и связка с Telegram */
const LINKS_INCLUDE = {
  domains: {
    select: { domain: true },
    orderBy: [{ position: 'asc' }, { domain: 'asc' }],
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

  /** Тексты всех проектов — посчитать, где владельцы написали свои */
  async findAllTexts(): Promise<Pick<Project, 'id' | 'texts'>[]> {
    return prisma.project.findMany({ select: { id: true, texts: true } });
  },

  async findByAccountId(accountId: number): Promise<Project[]> {
    return prisma.project.findMany({ where: { accountId }, orderBy: { id: 'asc' } });
  },

  async create(data: CreateProjectData): Promise<Project> {
    return prisma.project.create({ data: toCreateInput(data) });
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
      return tx.project.create({ data: toCreateInput(data) });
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

  /**
   * Название, домены и переданные отметки мастера одной транзакцией: домены становятся
   * ровно присланными и в присланном порядке — лишние удаляются, новые
   * добавляются, у оставшихся переписывается место.
   */
  async updateSite(id: number, data: UpdateSiteData): Promise<Project> {
    const project = prisma.project.update({
      where: { id },
      data: {
        name: data.name,
        ...(data.wizardSteps === undefined ? {} : { wizardSteps: data.wizardSteps }),
      },
    });
    const results = await prisma.$transaction([
      prisma.projectDomain.deleteMany({
        where: { projectId: id, domain: { notIn: [...data.domains] } },
      }),
      ...data.domains.map((domain, position) =>
        prisma.projectDomain.upsert({
          where: { projectId_domain: { projectId: id, domain } },
          create: { projectId: id, domain, position },
          update: { position },
        })
      ),
      project,
    ]);
    return results[results.length - 1] as Project;
  },

  /** Отметки шагов мастера целиком */
  async updateWizardSteps(id: number, wizardSteps: Prisma.InputJsonValue): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { wizardSteps } });
  },

  /** true — принимать обращения с любых сайтов, без проверки домена */
  async updateAllowAnyOrigin(id: number, allowAnyOrigin: boolean): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { allowAnyOrigin } });
  },

  /** Вид виджета: заменяет сохранённые настройки целиком */
  async updateWidgetSettings(id: number, widgetSettings: Prisma.InputJsonObject): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { widgetSettings } });
  },

  /** Тексты проекта для посетителя: заменяет сохранённые целиком; пусто — везде тексты сервиса */
  async updateTexts(id: number, texts: Prisma.InputJsonObject): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { texts } });
  },

  /** null — вернуть часовой пояс сервиса по умолчанию */
  async updateTimezone(id: number, timezone: string | null): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { timezone } });
  },

  /** Вкладка «Сроки»: все шесть полей сразу */
  async updateTiming(id: number, data: TimingFields): Promise<Project> {
    return prisma.project.update({ where: { id }, data });
  },
};
