import type { Account, AccountStatus } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface CreateAccountData {
  tgUserId?: bigint | null | undefined;
  tgUsername?: string | null | undefined;
  name?: string | null | undefined;
  status?: AccountStatus | undefined;
  requestSite?: string | null | undefined;
  requestNote?: string | null | undefined;
}

/**
 * @имя в Telegram в том виде, в каком оно хранится: без @ и в нижнем регистре.
 * Telegram не различает регистр имён, а база проверяет вид правилом
 * accounts_tg_username_normalized — запись с @ или заглавными она не примет.
 */
export function normalizeTgUsername(username: string): string {
  return username.trim().replace(/^@/, '').toLowerCase();
}

/** Пустое имя — NULL, а не пустая строка: правило базы пустую строку пропускает */
function toStoredUsername(username: string | null | undefined): string | null {
  const normalized = username ? normalizeTgUsername(username) : '';
  return normalized === '' ? null : normalized;
}

export const accountRepository = {
  async findById(id: number): Promise<Account | null> {
    return prisma.account.findUnique({ where: { id } });
  },

  async findByTgUserId(tgUserId: bigint): Promise<Account | null> {
    return prisma.account.findUnique({ where: { tgUserId } });
  },

  /**
   * Приглашение по @имени — аккаунт без Telegram-номера. Аккаунт с номером
   * чужой, даже если имя совпадает: Telegram отдаёт освободившееся имя другому
   * человеку, а у старого аккаунта оно остаётся записанным. Приглашений с одним
   * именем может быть несколько — берётся самое раннее.
   */
  async findInvitationByTgUsername(tgUsername: string): Promise<Account | null> {
    return prisma.account.findFirst({
      where: { tgUsername: normalizeTgUsername(tgUsername), tgUserId: null },
      orderBy: { id: 'asc' },
    });
  },

  async create(data: CreateAccountData): Promise<Account> {
    return prisma.account.create({
      data: {
        tgUserId: data.tgUserId ?? null,
        tgUsername: toStoredUsername(data.tgUsername),
        name: data.name ?? null,
        requestSite: data.requestSite ?? null,
        requestNote: data.requestNote ?? null,
        ...(data.status ? { status: data.status } : {}),
      },
    });
  },

  async updateTgUserId(id: number, tgUserId: bigint): Promise<Account> {
    return prisma.account.update({ where: { id }, data: { tgUserId } });
  },

  async updateStatus(id: number, status: AccountStatus): Promise<Account> {
    return prisma.account.update({ where: { id }, data: { status } });
  },

  /** Отметка входа в админку */
  async recordLogin(id: number): Promise<Account> {
    return prisma.account.update({ where: { id }, data: { lastLoginAt: new Date() } });
  },
};
