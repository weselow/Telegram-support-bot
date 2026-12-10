import type { Account, AccountStatus } from '../generated/prisma/client.js';
import { DEFAULT_PROJECT_LIMIT, projectLimitOf } from '../constants/project.js';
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
  | { status: 'invited'; accountId: number }
  | { status: 'invalid_username' }
  /** С этим @именем уже входили: решение — в строке заявки или аккаунта, не приглашением */
  | { status: 'username_has_account'; accountId: number; accountStatus: AccountStatus }
  | { status: 'account_blocked' | 'already_invited'; accountId: number };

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
  /** Действующий предел: своё число или общий */
  projectLimit: number;
  /** Своё число, заданное владельцем сервиса; null — действует общий */
  customProjectLimit: number | null;
  lastLoginAt: string | null;
}

/** Предел проектов аккаунта после правки владельцем сервиса */
export interface ProjectLimitResult {
  accountId: number;
  projectLimit: number;
  customProjectLimit: number | null;
}

/** Заявки, ждущие решения, и аккаунты с доступом или закрытым доступом */
export async function listServiceAccounts(): Promise<{
  applications: ApplicationView[];
  accounts: AccountView[];
  defaultProjectLimit: number;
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
      customProjectLimit: account.projectLimit,
      lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
    })),
    defaultProjectLimit: DEFAULT_PROJECT_LIMIT,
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

/**
 * Своё число проектов аккаунта (null — общий предел). Проекты, созданные сверх
 * нового числа, остаются: предел мешает только заводить новые. null — аккаунта нет.
 */
export async function setProjectLimit(
  actorAccountId: number,
  accountId: number,
  projectLimit: number | null
): Promise<ProjectLimitResult | null> {
  const account = await accountRepository.findById(accountId);
  if (!account || !(await accountRepository.updateProjectLimit(accountId, projectLimit))) {
    return null;
  }
  logger.info(
    { actorAccountId, accountId, from: account.projectLimit, to: projectLimit },
    'Account project limit changed'
  );
  return {
    accountId,
    projectLimit: projectLimitOf({ projectLimit }),
    customProjectLimit: projectLimit,
  };
}

/**
 * Приглашение по @имени — только когда ни у кого с Telegram-номером этого
 * имени нет. Входивший аккаунт приглашением не допускается: записанное имя
 * могло устареть и принадлежать уже другому человеку, решать — по строке
 * заявки или аккаунта. Новое приглашение — допущенный аккаунт без номера:
 * его заберёт первый вход с этим именем (claimInvitedAccount).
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
    return {
      status: 'username_has_account',
      accountId: signedIn.id,
      accountStatus: signedIn.status,
    };
  }
  const invitation = await accountRepository.findInvitationByTgUsername(username);
  if (invitation) {
    const status = invitation.status === 'BLOCKED' ? 'account_blocked' : 'already_invited';
    return { status, accountId: invitation.id };
  }
  const invited = await accountRepository.create({ tgUsername: username, status: 'APPROVED' });
  logger.info(
    { actorAccountId, accountId: invited.id, from: null, to: 'APPROVED' },
    'Account invited'
  );
  return { status: 'invited', accountId: invited.id };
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
