import { randomBytes } from 'node:crypto';
import type {
  TelegramConnection,
  TelegramConnectionStatus,
} from '../../generated/prisma/client.js';
import { prisma } from '../client.js';
import { decryptToken, encryptToken } from '../../utils/token-crypto.js';

/** Секрет webhook: Telegram допускает до 256 знаков A-Z, a-z, 0-9, _ и - */
const WEBHOOK_SECRET_BYTES = 32;

export interface CreateTelegramConnectionData {
  projectId: number;
  botId: bigint;
  botUsername: string;
  botName?: string | null | undefined;
  /** Открытый токен — шифруется здесь же, в базу попадает только шифр */
  botToken: string;
  groupId?: bigint | null | undefined;
  groupTitle?: string | null | undefined;
  /** Кто привязал группу; без группы не записывается */
  groupLinkedByTgUserId?: bigint | null | undefined;
}

export interface UpdateTelegramConnectionData {
  botId?: bigint | undefined;
  botUsername?: string | undefined;
  botName?: string | null | undefined;
  /** Открытый токен — шифруется здесь же */
  botToken?: string | undefined;
  /** null — отвязать группу. Тот же номер, что в базе, сменой группы не считается */
  groupId?: bigint | null | undefined;
  groupTitle?: string | null | undefined;
  /** Кто привязал группу — записывается только при смене группы */
  groupLinkedByTgUserId?: bigint | null | undefined;
  status?: TelegramConnectionStatus | undefined;
}

export interface RelinkGroupData {
  groupId: bigint;
  groupTitle: string;
  groupLinkedByTgUserId: bigint;
}

export interface RelinkGroupResult {
  previousStatus: TelegramConnectionStatus;
  topics: { id: string; topicId: number | null }[];
}

/** Поля со значением undefined в изменение не попадают — в базе они не трогаются */
function definedOnly<T extends object>(
  fields: T
): Partial<{ [K in keyof T]: Exclude<T[K], undefined> }> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as Partial<{ [K in keyof T]: Exclude<T[K], undefined> }>;
}

/**
 * Место хранения шифра (дополнительные данные GCM): токен, переставленный в
 * базе в связку другого проекта, не расшифруется. Номер проекта у связки не
 * меняется — он и ключ поиска, и уникален.
 */
function botTokenContext(projectId: number): string {
  return `telegram_connection:${String(projectId)}`;
}

interface GroupLink {
  groupId?: bigint | null;
  groupLinkedAt?: Date | null;
  groupLinkedByTgUserId?: bigint | null;
}

/**
 * Изменение привязки группы. Время и автор привязки меняются только при смене
 * номера группы: тот же номер ещё раз (например, при перезаписи токена) — не
 * перепривязка. Отвязка очищает и время, и автора.
 *
 * Сверка и запись — два запроса без блокировки: группу проекта привязывает
 * один владелец через один бот, а худший исход гонки — неточное время привязки.
 */
async function groupLinkChange(
  projectId: number,
  groupId: bigint | null,
  linkedBy: bigint | null
): Promise<GroupLink> {
  const current = await prisma.telegramConnection.findUnique({
    where: { projectId },
    select: { groupId: true },
  });
  if (current?.groupId === groupId) {
    return {};
  }
  return groupId === null
    ? { groupId, groupLinkedAt: null, groupLinkedByTgUserId: null }
    : { groupId, groupLinkedAt: new Date(), groupLinkedByTgUserId: linkedBy };
}

/**
 * Связка проекта с Telegram. Токен бота открытым видом не выходит отсюда нигде,
 * кроме getBotToken: методы записи принимают открытый токен и шифруют его сами,
 * методы find* отдают запись с шифром. Так расшифровку не забыть, а токен не
 * попадёт случайно в ответ API или в журнал вместе с записью.
 */
export const telegramConnectionRepository = {
  /**
   * Группа и сброс прежних тем фиксируются вместе; новые темы не затираются.
   * Если старая группа ещё работает, тема, открытая между чтением тем и фиксацией,
   * остаётся за посетителем с номером темы из старой группы.
   */
  async relinkGroup(projectId: number, data: RelinkGroupData): Promise<RelinkGroupResult> {
    return prisma.$transaction(async (tx) => {
      const previous = await tx.telegramConnection.findUnique({ where: { projectId } });
      if (!previous) throw new Error(`Project ${String(projectId)} has no Telegram connection`);
      const changed = previous.groupId !== data.groupId;
      const topics =
        changed && previous.groupId !== null
          ? await tx.user.findMany({
              where: { projectId, topicId: { not: null } },
              select: { id: true, topicId: true },
            })
          : [];
      await tx.telegramConnection.update({
        where: { projectId },
        data: changed ? { ...data, groupLinkedAt: new Date() } : { groupTitle: data.groupTitle },
      });
      if (topics.length > 0) {
        await tx.user.updateMany({
          where: { projectId, OR: topics.map(({ id, topicId }) => ({ id, topicId })) },
          data: { topicId: null, cardMessageId: null },
        });
      }
      return { previousStatus: previous.status, topics };
    });
  },

  async create(data: CreateTelegramConnectionData): Promise<TelegramConnection> {
    const groupId = data.groupId ?? null;
    return prisma.telegramConnection.create({
      data: {
        projectId: data.projectId,
        botId: data.botId,
        botUsername: data.botUsername,
        botName: data.botName ?? null,
        botTokenEncrypted: encryptToken(data.botToken, botTokenContext(data.projectId)),
        webhookSecret: randomBytes(WEBHOOK_SECRET_BYTES).toString('hex'),
        groupId,
        groupTitle: data.groupTitle ?? null,
        groupLinkedAt: groupId === null ? null : new Date(),
        groupLinkedByTgUserId: groupId === null ? null : (data.groupLinkedByTgUserId ?? null),
      },
    });
  },

  async findByProjectId(projectId: number): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { projectId } });
  },

  /** Только победившая смена состояния создаёт событие и уведомление. Новый токен меняют отдельно. */
  async changeStatus(projectId: number, status: TelegramConnectionStatus): Promise<boolean> {
    const result = await prisma.telegramConnection.updateMany({
      where: {
        projectId,
        status: { notIn: status === 'TOKEN_REVOKED' ? [status] : [status, 'TOKEN_REVOKED'] },
      },
      data: { status, statusChangedAt: new Date() },
    });
    return result.count > 0;
  },

  async findByBotId(botId: bigint): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { botId } });
  },

  async findByGroupId(groupId: bigint): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { groupId } });
  },

  async findByLinkCode(linkCode: string): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { linkCode } });
  },

  async setLinkCode(projectId: number, linkCode: string, linkCodeExpiresAt: Date): Promise<void> {
    await prisma.telegramConnection.update({
      where: { projectId },
      data: { linkCode, linkCodeExpiresAt },
    });
  },

  async clearLinkCode(projectId: number): Promise<void> {
    await prisma.telegramConnection.update({
      where: { projectId },
      data: { linkCode: null, linkCodeExpiresAt: null },
    });
  },

  /**
   * Связки, бота которых запускают при старте: все, кроме тех, где токен
   * отозван. Потерявший группу бот запускается — через него группу привязывают
   * заново.
   */
  async findStartable(): Promise<TelegramConnection[]> {
    return prisma.telegramConnection.findMany({
      where: { status: { not: 'TOKEN_REVOKED' } },
      orderBy: { projectId: 'asc' },
    });
  },

  /**
   * Открытый токен бота проекта; null — у проекта нет связки. Неверный ключ
   * или испорченная запись — исключение: молча вернуть пустоту значило бы
   * выдать «бота нет» вместо поломки, которую надо чинить.
   */
  async getBotToken(projectId: number): Promise<string | null> {
    const connection = await prisma.telegramConnection.findUnique({
      where: { projectId },
      select: { botTokenEncrypted: true },
    });
    return connection
      ? decryptToken(connection.botTokenEncrypted, botTokenContext(projectId))
      : null;
  },

  /** Смена группы ставит время и автора привязки, смена состояния — время смены состояния */
  async update(projectId: number, data: UpdateTelegramConnectionData): Promise<TelegramConnection> {
    const { botToken, groupId, groupLinkedByTgUserId, ...fields } = data;
    const groupLink =
      groupId === undefined
        ? {}
        : await groupLinkChange(projectId, groupId, groupLinkedByTgUserId ?? null);
    return prisma.telegramConnection.update({
      where: { projectId },
      data: {
        ...definedOnly(fields),
        ...groupLink,
        ...definedOnly({
          botTokenEncrypted:
            botToken === undefined ? undefined : encryptToken(botToken, botTokenContext(projectId)),
          statusChangedAt: data.status === undefined ? undefined : new Date(),
        }),
      },
    });
  },
};
