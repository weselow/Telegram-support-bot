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
}

export interface UpdateTelegramConnectionData {
  botId?: bigint | undefined;
  botUsername?: string | undefined;
  botName?: string | null | undefined;
  /** Открытый токен — шифруется здесь же */
  botToken?: string | undefined;
  groupId?: bigint | null | undefined;
  groupTitle?: string | null | undefined;
  status?: TelegramConnectionStatus | undefined;
}

/** Поля со значением undefined в изменение не попадают — в базе они не трогаются */
function definedOnly<T extends object>(
  fields: T
): Partial<{ [K in keyof T]: Exclude<T[K], undefined> }> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as Partial<{ [K in keyof T]: Exclude<T[K], undefined> }>;
}

/** Время привязки группы: новая группа — сейчас, отвязка — пусто, без смены группы — не трогать */
function groupLinkedAtFor(groupId: bigint | null | undefined, now: Date): Date | null | undefined {
  if (groupId === undefined) {
    return undefined;
  }
  return groupId === null ? null : now;
}

/**
 * Связка проекта с Telegram. Токен бота открытым видом не выходит отсюда нигде,
 * кроме getBotToken: методы записи принимают открытый токен и шифруют его сами,
 * методы find* отдают запись с шифром. Так расшифровку не забыть, а токен не
 * попадёт случайно в ответ API или в журнал вместе с записью.
 */
export const telegramConnectionRepository = {
  async create(data: CreateTelegramConnectionData): Promise<TelegramConnection> {
    const groupId = data.groupId ?? null;
    return prisma.telegramConnection.create({
      data: {
        projectId: data.projectId,
        botId: data.botId,
        botUsername: data.botUsername,
        botName: data.botName ?? null,
        botTokenEncrypted: encryptToken(data.botToken),
        webhookSecret: randomBytes(WEBHOOK_SECRET_BYTES).toString('hex'),
        groupId,
        groupTitle: data.groupTitle ?? null,
        groupLinkedAt: groupId === null ? null : new Date(),
      },
    });
  },

  async findByProjectId(projectId: number): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { projectId } });
  },

  async findByBotId(botId: bigint): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { botId } });
  },

  async findByGroupId(groupId: bigint): Promise<TelegramConnection | null> {
    return prisma.telegramConnection.findUnique({ where: { groupId } });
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
    return connection ? decryptToken(connection.botTokenEncrypted) : null;
  },

  /** Смена группы ставит время привязки, смена состояния — время смены состояния */
  async update(projectId: number, data: UpdateTelegramConnectionData): Promise<TelegramConnection> {
    const { botToken, ...fields } = data;
    const now = new Date();
    return prisma.telegramConnection.update({
      where: { projectId },
      data: {
        ...definedOnly(fields),
        ...definedOnly({
          botTokenEncrypted: botToken === undefined ? undefined : encryptToken(botToken),
          groupLinkedAt: groupLinkedAtFor(data.groupId, now),
          statusChangedAt: data.status === undefined ? undefined : now,
        }),
      },
    });
  },
};
