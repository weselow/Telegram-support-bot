import type { Account, AccountStatus } from '../generated/prisma/client.js';
import { projectLimitOf } from '../constants/project.js';
import { accountRepository, normalizeTgUsername } from '../db/repositories/account.repository.js';
import { logger } from '../utils/logger.js';
import { isServiceOwner } from './admin-account.service.js';
import {
  notifyAccessDecision,
  notifyNewApplication,
  type AccessDecision,
} from './service-bot-notify.service.js';

/**
 * Доступ к кабинету — решения владельца сервиса: допустить или отклонить
 * заявку, закрыть и вернуть доступ, пригласить по @имени; и заявка, которую
 * подаёт ещё не допущенный. Каждое решение — в журнал номерами, без имён.
 */

export type AccessAction = 'approve' | 'reject' | 'block' | 'unblock';

interface Transition {
  from: AccountStatus;
  to: AccountStatus;
  decision: AccessDecision;
  /** Владельца сервиса так не тронуть: он закрыл бы вход себе или другому владельцу */
  refusedForServiceOwner: boolean;
}

const TRANSITIONS: Record<AccessAction, Transition> = {
  approve: { from: 'PENDING', to: 'APPROVED', decision: 'approved', refusedForServiceOwner: false },
  reject: { from: 'PENDING', to: 'BLOCKED', decision: 'rejected', refusedForServiceOwner: true },
  block: { from: 'APPROVED', to: 'BLOCKED', decision: 'blocked', refusedForServiceOwner: true },
  unblock: {
    from: 'BLOCKED',
    to: 'APPROVED',
    decision: 'unblocked',
    refusedForServiceOwner: false,
  },
};

export const ACCESS_ACTIONS = Object.keys(TRANSITIONS) as AccessAction[];

/** @имя в Telegram: 5–32 знака, латиница, цифры и подчёркивание, начинается с буквы */
const TG_USERNAME_PATTERN = /^[a-z][a-z0-9_]{4,31}$/;

export type DecisionOutcome =
  | { status: 'changed'; accountStatus: AccountStatus; notified: boolean }
  | { status: 'not_found' | 'state_changed' | 'service_owner_protected' };

export type InvitationOutcome =
  | { status: 'invited' | 'approved'; accountId: number; notified: boolean }
  | {
      status:
        | 'invalid_username'
        | 'already_has_access'
        | 'account_blocked'
        | 'already_invited'
        | 'state_changed';
    };

export interface ApplicationView {
  id: number;
  tgUsername: string | null;
  name: string | null;
  requestSite: string | null;
  requestNote: string | null;
  createdAt: string;
}

export interface AccountView {
  id: number;
  tgUsername: string | null;
  name: string | null;
  status: AccountStatus;
  isServiceOwner: boolean;
  projectCount: number;
  projectLimit: number;
  lastLoginAt: string | null;
}

/** Заявки, ждущие решения, и аккаунты с доступом или закрытым доступом */
export async function listServiceAccounts(): Promise<{
  applications: ApplicationView[];
  accounts: AccountView[];
}> {
  const [applications, accounts] = await Promise.all([
    accountRepository.findApplications(),
    accountRepository.findWithAccess(),
  ]);
  return {
    applications: applications.map((account) => ({
      id: account.id,
      tgUsername: account.tgUsername,
      name: account.name,
      requestSite: account.requestSite,
      requestNote: account.requestNote,
      createdAt: account.createdAt.toISOString(),
    })),
    accounts: accounts.map((account) => ({
      id: account.id,
      tgUsername: account.tgUsername,
      name: account.name,
      status: account.status,
      isServiceOwner: isServiceOwner(account.tgUserId),
      projectCount: account._count.projects,
      projectLimit: projectLimitOf(account),
      lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
    })),
  };
}

/** Смена статуса со сверкой прежнего; удалась — в журнал и сообщение человеку */
async function applyTransition(
  actorAccountId: number,
  account: Account,
  transition: Transition
): Promise<boolean | null> {
  const { from, to } = transition;
  if (!(await accountRepository.changeStatus(account.id, from, to))) {
    logger.info(
      { actorAccountId, accountId: account.id, from, to },
      'Account access already changed'
    );
    return null;
  }
  logger.info({ actorAccountId, accountId: account.id, from, to }, 'Account access changed');
  return notifyAccessDecision(account, transition.decision);
}

/** Решение владельца сервиса по аккаунту */
export async function decideAccess(
  actorAccountId: number,
  accountId: number,
  action: AccessAction
): Promise<DecisionOutcome> {
  const transition = TRANSITIONS[action];
  const account = await accountRepository.findById(accountId);
  if (!account) {
    return { status: 'not_found' };
  }
  if (transition.refusedForServiceOwner && isServiceOwner(account.tgUserId)) {
    return { status: 'service_owner_protected' };
  }
  const notified = await applyTransition(actorAccountId, account, transition);
  if (notified === null) {
    return { status: 'state_changed' };
  }
  return { status: 'changed', accountStatus: transition.to, notified };
}

/** Уже входивший с этим @именем: заявку — допустить, остальное — отказ с причиной */
async function inviteSignedIn(
  actorAccountId: number,
  account: Account
): Promise<InvitationOutcome> {
  if (account.status === 'APPROVED') {
    return { status: 'already_has_access' };
  }
  if (account.status === 'BLOCKED') {
    return { status: 'account_blocked' };
  }
  const notified = await applyTransition(actorAccountId, account, TRANSITIONS.approve);
  return notified === null
    ? { status: 'state_changed' }
    : { status: 'approved', accountId: account.id, notified };
}

/**
 * Приглашение по @имени. Человек, который уже входил, — по его аккаунту;
 * иначе — новый допущенный аккаунт без номера: его заберёт первый вход
 * с этим именем (claimInvitedAccount).
 */
export async function inviteByUsername(
  actorAccountId: number,
  rawUsername: string
): Promise<InvitationOutcome> {
  const username = normalizeTgUsername(rawUsername);
  if (!TG_USERNAME_PATTERN.test(username)) {
    return { status: 'invalid_username' };
  }
  const signedIn = await accountRepository.findLatestSignedInByTgUsername(username);
  if (signedIn) {
    return inviteSignedIn(actorAccountId, signedIn);
  }
  if (await accountRepository.findInvitationByTgUsername(username)) {
    return { status: 'already_invited' };
  }
  const invited = await accountRepository.create({ tgUsername: username, status: 'APPROVED' });
  logger.info(
    { actorAccountId, accountId: invited.id, from: null, to: 'APPROVED' },
    'Account invited'
  );
  return { status: 'invited', accountId: invited.id, notified: false };
}

/**
 * Заявка на доступ от ожидающего аккаунта. Повторная подача перезаписывает
 * поля; владельцам сервиса бот пишет только о первой — иначе заявитель
 * засыпал бы их сообщениями. false — аккаунт уже не ждёт решения.
 */
export async function submitApplication(
  account: Account,
  application: { site: string; note: string | null }
): Promise<boolean> {
  const saved = await accountRepository.saveApplication(
    account.id,
    application.site,
    application.note
  );
  if (saved === null) {
    logger.info({ accountId: account.id }, 'Access application refused: account is not pending');
    return false;
  }
  logger.info({ accountId: account.id, first: saved === 'first' }, 'Access application saved');
  if (saved === 'first') {
    await notifyNewApplication(account, application);
  }
  return true;
}
