import type { Account, AccountStatus } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Аккаунт с числом его проектов — для списка владельца сервиса */
export type AccountWithProjectCount = Account & { _count: { projects: number } };

/** Имя и @имя из Telegram — каким человек вошёл в этот раз */
export interface TelegramProfile {
  tgUsername: string | null;
  name: string | null;
}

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

function profileData(profile: TelegramProfile) {
  return { tgUsername: toStoredUsername(profile.tgUsername), name: profile.name };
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

  /**
   * Смена статуса, только если он всё ещё прежний: два владельца сервиса,
   * решившие одновременно, не перезапишут друг друга. false — статус уже другой
   * или аккаунта нет.
   */
  async changeStatus(id: number, from: AccountStatus, to: AccountStatus): Promise<boolean> {
    const result = await prisma.account.updateMany({
      where: { id, status: from },
      data: { status: to },
    });
    return result.count > 0;
  },

  /**
   * Своё число проектов аккаунта; null — общий предел. Уже созданные проекты
   * не трогаются. false — аккаунта нет.
   */
  async updateProjectLimit(id: number, projectLimit: number | null): Promise<boolean> {
    const result = await prisma.account.updateMany({ where: { id }, data: { projectLimit } });
    return result.count > 0;
  },

  /** Поданные заявки: ожидающие аккаунты с адресом сайта, новые сверху */
  async findApplications(): Promise<Account[]> {
    return prisma.account.findMany({
      where: { status: 'PENDING', requestSite: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  },

  /** Допущенные и заблокированные, включая приглашения без номера, с числом проектов */
  async findWithAccess(): Promise<AccountWithProjectCount[]> {
    return prisma.account.findMany({
      where: { status: { in: ['APPROVED', 'BLOCKED'] } },
      orderBy: { id: 'asc' },
      include: { _count: { select: { projects: true } } },
    });
  },

  /**
   * Вошедший хоть раз аккаунт (с Telegram-номером) с этим @именем. Записанное
   * имя обновляется при каждом входе, но у давно не входивших могло устареть,
   * поэтому таких аккаунтов бывает несколько — берётся самый свежий по времени
   * правки.
   */
  async findLatestSignedInByTgUsername(tgUsername: string): Promise<Account | null> {
    return prisma.account.findFirst({
      where: { tgUsername: normalizeTgUsername(tgUsername), tgUserId: { not: null } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
  },

  /**
   * Заявка ожидающего аккаунта: адрес сайта и пара слов. Пишется, только пока
   * аккаунт ждёт решения. Итог: first — подана впервые, again — перезаписана,
   * null — аккаунт уже не ждёт (допущен, отклонён или удалён).
   */
  async saveApplication(
    id: number,
    site: string,
    note: string | null
  ): Promise<'first' | 'again' | null> {
    const data = { requestSite: site, requestNote: note };
    const first = await prisma.account.updateMany({
      where: { id, status: 'PENDING', requestSite: null },
      data,
    });
    if (first.count > 0) {
      return 'first';
    }
    const again = await prisma.account.updateMany({ where: { id, status: 'PENDING' }, data });
    return again.count > 0 ? 'again' : null;
  },

  /** Имя и @имя из Telegram — при каждом входе: в Telegram их можно сменить */
  async updateProfile(id: number, profile: TelegramProfile): Promise<Account> {
    return prisma.account.update({ where: { id }, data: profileData(profile) });
  },

  /** Отметка входа в админку; заодно — свежие имя и @имя из Telegram */
  async recordLogin(id: number, profile: TelegramProfile): Promise<Account> {
    return prisma.account.update({
      where: { id },
      data: { ...profileData(profile), lastLoginAt: new Date() },
    });
  },
};
