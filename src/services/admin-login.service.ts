import { randomBytes } from 'node:crypto';
import type { Account } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { getRedisClient } from '../config/redis-client.js';
import { withTimeout } from '../utils/deadline.js';
import { logger } from '../utils/logger.js';
import { hashSecretToken, isSecretToken, newSecretToken } from '../utils/secret-token.js';
import { resolveLoginAccount, type TelegramLoginUser } from './admin-account.service.js';
import {
  ADMIN_REDIS_TIMEOUT_MS,
  createAdminSession,
  deleteAdminSession,
} from './admin-session.service.js';

/**
 * Вход в админку по одноразовой ссылке на служебного бота.
 *
 * Страница получает ссылку t.me/<бот>?start=login_<токен> и секрет ожидания
 * (в cookie). Владелец открывает ссылку — бот не впускает сразу, а спрашивает
 * кнопками «Войти» / «Это не я»: так ссылка, подброшенная чужим человеком, не
 * откроет ему админку без явного согласия. Страница опрашивает состояние по
 * секрету ожидания и после подтверждения получает сессию.
 *
 * Ключи Redis (все живут LOGIN_TTL_SECONDS):
 * - link:<хеш токена> → номер запроса; токен в Redis не хранится
 * - wait:<хеш секрета ожидания> → номер запроса
 * - request:<номер> → когда и откуда создан запрос
 * - opened:<номер> → кто открыл ссылку; ставится один раз (NX) — ссылка одноразовая
 * - outcome:<номер> → решение; ставится один раз (NX) — кнопку не нажать дважды
 */

export const LOGIN_TTL_SECONDS = 5 * 60;

/** Номер запроса в кнопках бота: 16 байт в base64url, влезает в 64 байта callback_data */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const KEY_PREFIX = 'admin:login:';

/** Откуда пришёл запрос входа — показывается в боте перед подтверждением */
export interface LoginOrigin {
  ip: string;
  userAgent: string | null;
}

interface StoredRequest extends LoginOrigin {
  createdAt: string;
}

export interface LoginRequestInfo extends LoginOrigin {
  requestId: string;
  createdAt: Date;
}

export interface CreatedLogin {
  link: string;
  waitSecret: string;
  expiresInSeconds: number;
}

export type OpenLinkResult =
  | { status: 'opened'; request: LoginRequestInfo }
  | { status: 'expired' }
  | { status: 'reused' };

export type DecisionResult =
  | { status: 'confirmed'; account: Account }
  | { status: 'blocked' | 'rejected' | 'expired' | 'foreign' | 'decided' };

/** deciding — кнопка нажата, аккаунт ещё ищется; failed — поиск отказал */
type Outcome =
  | { result: 'deciding' | 'rejected' | 'blocked' | 'failed' }
  | { result: 'confirmed'; accountId: number };

/** confirmed — вход состоялся: сессия уже записана, sessionToken — для cookie */
export type LoginStatus =
  | { status: 'waiting' | 'opened' | 'rejected' | 'blocked' | 'failed' | 'expired' }
  | { status: 'confirmed'; accountId: number; sessionToken: string };

const keys = {
  link: (token: string) => `${KEY_PREFIX}link:${hashSecretToken(token)}`,
  wait: (secret: string) => `${KEY_PREFIX}wait:${hashSecretToken(secret)}`,
  request: (requestId: string) => `${KEY_PREFIX}request:${requestId}`,
  opened: (requestId: string) => `${KEY_PREFIX}opened:${requestId}`,
  outcome: (requestId: string) => `${KEY_PREFIX}outcome:${requestId}`,
};

/** Команда Redis со сроком: недоступный Redis — отказ, а не зависание */
function redisCall<T>(call: Promise<T>): Promise<T> {
  return withTimeout(call, ADMIN_REDIS_TIMEOUT_MS, 'Admin login storage');
}

/** SET с NX: true — ключ поставлен этим вызовом */
async function setOnce(key: string, value: string): Promise<boolean> {
  const answer = await redisCall(getRedisClient().set(key, value, 'EX', LOGIN_TTL_SECONDS, 'NX'));
  return answer === 'OK';
}

async function writeOutcome(requestId: string, outcome: Outcome): Promise<void> {
  await redisCall(
    getRedisClient().set(keys.outcome(requestId), JSON.stringify(outcome), 'KEEPTTL', 'XX')
  );
}

async function readOutcome(requestId: string): Promise<Outcome | null> {
  const raw = await redisCall(getRedisClient().get(keys.outcome(requestId)));
  return raw === null ? null : (JSON.parse(raw) as Outcome);
}

export async function createLoginRequest(origin: LoginOrigin): Promise<CreatedLogin> {
  const requestId = randomBytes(16).toString('base64url');
  const token = newSecretToken();
  const waitSecret = newSecretToken();
  const stored: StoredRequest = { ...origin, createdAt: new Date().toISOString() };
  const redis = getRedisClient();
  await redisCall(
    Promise.all([
      redis.set(keys.request(requestId), JSON.stringify(stored), 'EX', LOGIN_TTL_SECONDS),
      redis.set(keys.link(token), requestId, 'EX', LOGIN_TTL_SECONDS),
      redis.set(keys.wait(waitSecret), requestId, 'EX', LOGIN_TTL_SECONDS),
    ])
  );
  logger.info({ requestId, ip: origin.ip }, 'Admin login link created');
  return {
    link: `https://t.me/${env.SERVICE_BOT_USERNAME}?start=login_${token}`,
    waitSecret,
    expiresInSeconds: LOGIN_TTL_SECONDS,
  };
}

async function readRequest(requestId: string): Promise<LoginRequestInfo | null> {
  const raw = await redisCall(getRedisClient().get(keys.request(requestId)));
  if (raw === null) {
    return null;
  }
  const stored = JSON.parse(raw) as StoredRequest;
  return { ...stored, requestId, createdAt: new Date(stored.createdAt) };
}

/**
 * Владелец открыл ссылку в боте. Ссылку открывает один человек и один раз:
 * повтор — reused, даже от того же человека.
 */
export async function openLoginLink(token: string, tgUserId: bigint): Promise<OpenLinkResult> {
  const requestId = isSecretToken(token)
    ? await redisCall(getRedisClient().get(keys.link(token)))
    : null;
  if (requestId === null) {
    logger.info({ tgUserId: tgUserId.toString() }, 'Admin login link expired or unknown');
    return { status: 'expired' };
  }
  const context = { requestId, tgUserId: tgUserId.toString() };
  if (!(await setOnce(keys.opened(requestId), tgUserId.toString()))) {
    logger.warn(context, 'Admin login link used again');
    return { status: 'reused' };
  }
  const request = await readRequest(requestId);
  if (request === null) {
    logger.info(context, 'Admin login link expired or unknown');
    return { status: 'expired' };
  }
  logger.info(context, 'Admin login link opened');
  return { status: 'opened', request };
}

/** Решение может принять только тот, кто открыл ссылку, и только пока запрос жив */
async function checkDecider(requestId: string, tgUserId: bigint) {
  const redis = getRedisClient();
  const [opener, request] = await redisCall(
    Promise.all([redis.get(keys.opened(requestId)), redis.exists(keys.request(requestId))])
  );
  if (opener === null || request === 0) {
    return 'expired';
  }
  return opener === tgUserId.toString() ? 'ok' : 'foreign';
}

async function confirm(requestId: string, user: TelegramLoginUser): Promise<DecisionResult> {
  const context = { requestId, tgUserId: String(user.id) };
  let account: Account;
  try {
    account = await resolveLoginAccount(user);
  } catch (error) {
    await writeOutcome(requestId, { result: 'failed' });
    throw error;
  }
  if (account.status === 'BLOCKED') {
    await writeOutcome(requestId, { result: 'blocked' });
    logger.warn({ ...context, accountId: account.id }, 'Admin login refused: account blocked');
    return { status: 'blocked' };
  }
  await writeOutcome(requestId, { result: 'confirmed', accountId: account.id });
  logger.info(
    { ...context, accountId: account.id, accountStatus: account.status },
    'Admin login confirmed'
  );
  return { status: 'confirmed', account };
}

/**
 * Кнопка «Войти» или «Это не я». Нажатие засчитывается один раз; «Это не я»
 * гасит запрос — страница узнает об отказе.
 */
export async function decideLogin(
  requestId: string,
  user: TelegramLoginUser,
  decision: 'confirm' | 'reject'
): Promise<DecisionResult> {
  const context = { requestId, tgUserId: String(user.id) };
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    return { status: 'expired' };
  }
  const decider = await checkDecider(requestId, BigInt(user.id));
  if (decider !== 'ok') {
    logger.warn({ ...context, reason: decider }, 'Admin login decision refused');
    return { status: decider };
  }
  if (!(await setOnce(keys.outcome(requestId), JSON.stringify({ result: 'deciding' })))) {
    logger.warn(context, 'Admin login already decided');
    return { status: 'decided' };
  }
  if (decision === 'reject') {
    await writeOutcome(requestId, { result: 'rejected' });
    logger.warn(context, 'Admin login rejected: "not me"');
    return { status: 'rejected' };
  }
  return confirm(requestId, user);
}

async function statusWithoutOutcome(requestId: string): Promise<LoginStatus> {
  const opened = await redisCall(getRedisClient().exists(keys.opened(requestId)));
  return { status: opened === 1 ? 'opened' : 'waiting' };
}

/**
 * Подтверждённый вход превращается в сессию. Сессия пишется до того, как
 * решение забрано: отказ записи оставляет решение на месте, и следующий опрос
 * страницы попробует снова — человек не начинает вход заново. Решение забирает
 * один опрос (GETDEL); проигравший соседний опрос стирает свою лишнюю сессию.
 */
async function takeConfirmedLogin(
  requestId: string,
  waitSecret: string,
  accountId: number
): Promise<LoginStatus> {
  const sessionToken = await createAdminSession(accountId);
  const redis = getRedisClient();
  const taken = await redisCall(redis.getdel(keys.outcome(requestId)));
  if (taken === null) {
    await deleteAdminSession(sessionToken);
    return { status: 'expired' };
  }
  try {
    await redisCall(redis.del(keys.wait(waitSecret)));
  } catch (error) {
    // Решение уже забрано: сессию отдать надо, а секрет ожидания истечёт сам
    logger.warn({ requestId, error }, 'Could not delete admin login wait secret');
  }
  return { status: 'confirmed', accountId, sessionToken };
}

/**
 * Состояние входа для страницы. Подтверждённый вход отдаётся один раз — с
 * готовой сессией. Окончательный отказ гасит секрет ожидания.
 */
export async function readLoginStatus(waitSecret: string): Promise<LoginStatus> {
  const redis = getRedisClient();
  const requestId = isSecretToken(waitSecret)
    ? await redisCall(redis.get(keys.wait(waitSecret)))
    : null;
  if (requestId === null) {
    return { status: 'expired' };
  }
  const outcome = await readOutcome(requestId);
  if (outcome === null || outcome.result === 'deciding') {
    return statusWithoutOutcome(requestId);
  }
  if (outcome.result !== 'confirmed') {
    await redisCall(redis.del(keys.wait(waitSecret)));
    return { status: outcome.result };
  }
  return takeConfirmedLogin(requestId, waitSecret, outcome.accountId);
}
