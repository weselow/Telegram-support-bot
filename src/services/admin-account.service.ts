import type { Account } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { accountRepository, normalizeTgUsername } from '../db/repositories/account.repository.js';
import { logger } from '../utils/logger.js';

/**
 * Кто входит в админку: аккаунт по Telegram-номеру, приглашённый — по @имени,
 * остальные получают новый аккаунт-заявку. Номера из SERVICE_OWNER_TG_IDS —
 * владельцы сервиса.
 */

/** service_owner — владелец сервиса (номер в SERVICE_OWNER_TG_IDS); owner — владелец проектов */
export type AdminRole = 'service_owner' | 'owner';

/** Тот, кто подтвердил вход в служебном боте, — поля пользователя Telegram */
export interface TelegramLoginUser {
  id: number;
  username?: string | undefined;
  firstName: string;
  lastName?: string | undefined;
}

export function isServiceOwner(tgUserId: bigint | null): boolean {
  return tgUserId !== null && env.SERVICE_OWNER_TG_IDS.includes(tgUserId);
}

/** Роль считается при каждом обращении: убранный из окружения номер сразу теряет права */
export function adminRole(account: Account): AdminRole {
  return isServiceOwner(account.tgUserId) ? 'service_owner' : 'owner';
}

function displayName(user: TelegramLoginUser): string {
  return [user.firstName, user.lastName].filter(Boolean).join(' ');
}

/**
 * Приглашённый по @имени, ещё не входивший: его аккаунт получает Telegram-номер.
 *
 * Принятый риск (решение по рецензии 9u9.6.1, R5): приглашение забирает тот,
 * кто носит это @имя в момент входа, — опечатка в приглашении или имя, которое
 * приглашённый сменил или ещё не завёл, отдают приглашение другому человеку.
 * После входа номер привязан, и дальше аккаунт ищется только по нему.
 */
async function claimInvitedAccount(user: TelegramLoginUser, tgUserId: bigint) {
  const username = normalizeTgUsername(user.username ?? '');
  if (username === '') {
    return null;
  }
  const invited = await accountRepository.findInvitationByTgUsername(username);
  if (!invited) {
    return null;
  }
  logger.info({ accountId: invited.id }, 'Invited account matched by Telegram username');
  return accountRepository.updateTgUserId(invited.id, tgUserId);
}

async function createAccount(user: TelegramLoginUser, tgUserId: bigint): Promise<Account> {
  const account = await accountRepository.create({
    tgUserId,
    tgUsername: user.username ?? null,
    name: displayName(user) || null,
    status: isServiceOwner(tgUserId) ? 'APPROVED' : 'PENDING',
  });
  logger.info({ accountId: account.id, status: account.status }, 'Account created on first login');
  return account;
}

/**
 * Номер из SERVICE_OWNER_TG_IDS одобрен всегда: его могли добавить в окружение
 * уже после того, как он подал заявку или был заблокирован
 */
async function approveServiceOwner(account: Account): Promise<Account> {
  if (account.status === 'APPROVED' || !isServiceOwner(account.tgUserId)) {
    return account;
  }
  logger.warn(
    { accountId: account.id, previousStatus: account.status },
    'Service owner account approved on login'
  );
  return accountRepository.updateStatus(account.id, 'APPROVED');
}

/**
 * Аккаунт того, кто подтвердил вход. Заблокированный возвращается как есть —
 * не впускать его решает вызывающий; остальным отмечается время входа.
 */
export async function resolveLoginAccount(user: TelegramLoginUser): Promise<Account> {
  const tgUserId = BigInt(user.id);
  const found =
    (await accountRepository.findByTgUserId(tgUserId)) ??
    (await claimInvitedAccount(user, tgUserId)) ??
    (await createAccount(user, tgUserId));
  const account = await approveServiceOwner(found);
  if (account.status === 'BLOCKED') {
    return account;
  }
  return accountRepository.recordLogin(account.id);
}
