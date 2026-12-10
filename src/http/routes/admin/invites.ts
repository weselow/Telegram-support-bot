import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import { PROJECT_LIMIT_MAX } from '../../../constants/project.js';
import {
  ACCESS_ACTIONS,
  decideAccess,
  inviteByUsername,
  listServiceAccounts,
  setProjectLimit,
  submitApplication,
  type AccessAction,
} from '../../../services/account-access.service.js';
import { hasHiddenChars } from '../../../utils/hidden-chars.js';
import { logger } from '../../../utils/logger.js';
import { getAdminSession } from '../../utils/admin-session.js';

/**
 * Заявки и приглашения. Разделы владельца сервиса — /api/admin/service/*,
 * они регистрируются за requireServiceOwner; заявку подаёт сам ожидающий.
 */

const SITE_MIN_LENGTH = 3;
const SITE_MAX_LENGTH = 200;
const NOTE_MAX_LENGTH = 500;

const ACCOUNT_ID_PATTERN = /^[1-9][0-9]{0,9}$/;

/**
 * Отказ с кодом и пояснением для разработчика; текст для человека выбирает
 * страница. details — подробности отказа рядом с кодом (номер аккаунта и т. п.)
 */
function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {}
) {
  return reply.code(status).send({ success: false, error: { code, message, ...details } });
}

function sendNotFound(reply: FastifyReply) {
  return sendError(reply, 404, 'NOT_FOUND', 'Account not found');
}

/** Сбой базы: в журнал и Sentry, человеку — «попробуйте позже» */
function sendFailure(reply: FastifyReply, error: unknown, action: string) {
  logger.error({ error, action }, 'Account access request failed');
  captureError(error, { action });
  return sendError(reply, 500, 'INTERNAL_ERROR', 'Could not complete the request, try again');
}

function fieldOf(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined;
}

/** Номер аккаунта из адреса; null — не целое положительное число */
function parseAccountId(raw: string): number | null {
  if (!ACCOUNT_ID_PATTERN.test(raw)) {
    return null;
  }
  const id = Number(raw);
  return id <= 2_147_483_647 ? id : null;
}

function isAccessAction(value: string): value is AccessAction {
  return (ACCESS_ACTIONS as string[]).includes(value);
}

/** GET /api/admin/service/accounts — заявки и аккаунты */
async function listAccounts(_request: FastifyRequest, reply: FastifyReply) {
  try {
    return await reply.send({ success: true, data: await listServiceAccounts() });
  } catch (error) {
    return sendFailure(reply, error, 'listServiceAccounts');
  }
}

const DECISION_REFUSALS = {
  not_found: [404, 'NOT_FOUND', 'Account not found'],
  state_changed: [409, 'ACCOUNT_STATE_CHANGED', 'Account status has already changed'],
  service_owner_protected: [
    409,
    'SERVICE_OWNER_PROTECTED',
    'Service owner access cannot be closed',
  ],
} as const;

/** POST /api/admin/service/accounts/:id/:action — допустить, отклонить, закрыть, вернуть */
async function decide(
  request: FastifyRequest<{ Params: { id: string; action: string } }>,
  reply: FastifyReply
) {
  const accountId = parseAccountId(request.params.id);
  const { action } = request.params;
  if (accountId === null || !isAccessAction(action)) {
    return sendNotFound(reply);
  }
  const actor = getAdminSession(request).account;
  try {
    const outcome = await decideAccess(actor.id, accountId, action);
    if (outcome.status !== 'changed') {
      const [status, code, message] = DECISION_REFUSALS[outcome.status];
      return await sendError(reply, status, code, message);
    }
    const { accountStatus, notified } = outcome;
    return await reply.send({
      success: true,
      data: { accountId, status: accountStatus, notified },
    });
  } catch (error) {
    return sendFailure(reply, error, 'decideAccountAccess');
  }
}

/** Своё число проектов: целое 0..PROJECT_LIMIT_MAX или null; undefined — не годится */
function parseProjectLimit(value: unknown): number | null | undefined {
  if (value === null) {
    return null;
  }
  const fits =
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= PROJECT_LIMIT_MAX;
  return fits ? value : undefined;
}

/** PATCH /api/admin/service/accounts/:id { projectLimit } — своё число проектов аккаунта */
async function changeProjectLimit(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply
) {
  const accountId = parseAccountId(request.params.id);
  if (accountId === null) {
    return sendNotFound(reply);
  }
  const projectLimit = parseProjectLimit(fieldOf(request.body, 'projectLimit'));
  if (projectLimit === undefined) {
    return sendError(
      reply,
      400,
      'INVALID_PROJECT_LIMIT',
      `Project limit must be a whole number from 0 to ${String(PROJECT_LIMIT_MAX)}, or null`
    );
  }
  try {
    const actor = getAdminSession(request).account;
    const result = await setProjectLimit(actor.id, accountId, projectLimit);
    return await (result ? reply.send({ success: true, data: result }) : sendNotFound(reply));
  } catch (error) {
    return sendFailure(reply, error, 'setAccountProjectLimit');
  }
}

const INVITATION_REFUSALS = {
  invalid_username: [400, 'INVALID_USERNAME', 'Telegram username is not valid'],
  username_has_account: [
    409,
    'USERNAME_HAS_ACCOUNT',
    'Someone with this username has signed in already, decide on their account',
  ],
  account_blocked: [409, 'ACCOUNT_BLOCKED', 'This account is blocked, restore its access instead'],
  already_invited: [409, 'ALREADY_INVITED', 'This username is already invited'],
} as const;

/** POST /api/admin/service/invitations { username } — пригласить по @имени */
async function invite(request: FastifyRequest, reply: FastifyReply) {
  const username = fieldOf(request.body, 'username');
  if (typeof username !== 'string') {
    return sendError(reply, 400, 'INVALID_USERNAME', 'Telegram username is not valid');
  }
  try {
    const outcome = await inviteByUsername(getAdminSession(request).account.id, username);
    if (outcome.status !== 'invited') {
      const { status: refusal, ...details } = outcome;
      const [status, code, message] = INVITATION_REFUSALS[refusal];
      return await sendError(reply, status, code, message, details);
    }
    return await reply.send({ success: true, data: { accountId: outcome.accountId } });
  } catch (error) {
    return sendFailure(reply, error, 'inviteAccount');
  }
}

/** Адрес сайта из заявки; null — пустой, слишком длинный, с невидимыми или управляющими знаками */
function parseSite(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const site = value.trim();
  const fits = site.length >= SITE_MIN_LENGTH && site.length <= SITE_MAX_LENGTH;
  return fits && !hasHiddenChars(site) ? site : null;
}

/** Пара слов о себе: нет — null; undefined — не годится */
function parseNote(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const note = value.trim();
  if (note.length > NOTE_MAX_LENGTH || hasHiddenChars(note, { multiline: true })) {
    return undefined;
  }
  return note === '' ? null : note;
}

/** POST /api/admin/application { site, note? } — заявка ожидающего аккаунта */
async function apply(request: FastifyRequest, reply: FastifyReply) {
  const site = parseSite(fieldOf(request.body, 'site'));
  if (site === null) {
    return sendError(reply, 400, 'INVALID_SITE', 'Site address must be 3 to 200 characters');
  }
  const note = parseNote(fieldOf(request.body, 'note'));
  if (note === undefined) {
    return sendError(reply, 400, 'INVALID_NOTE', 'Note must be at most 500 characters');
  }
  try {
    if (!(await submitApplication(getAdminSession(request).account, { site, note }))) {
      return await sendError(
        reply,
        409,
        'ACCOUNT_NOT_PENDING',
        'Account is not waiting for access'
      );
    }
    return await reply.send({ success: true, data: { requestSite: site, requestNote: note } });
  } catch (error) {
    return sendFailure(reply, error, 'submitAccessApplication');
  }
}

/** Заявка — для вошедшего, в том числе ожидающего (allowPending) */
export function adminApplicationRoute(fastify: FastifyInstance): void {
  fastify.post('/api/admin/application', { config: { allowPending: true } }, apply);
}

/** Разделы владельца сервиса: регистрировать только за requireServiceOwner */
export function adminServiceRoutes(fastify: FastifyInstance): void {
  fastify.get('/api/admin/service/accounts', listAccounts);
  fastify.post('/api/admin/service/accounts/:id/:action', decide);
  fastify.patch('/api/admin/service/accounts/:id', changeProjectLimit);
  fastify.post('/api/admin/service/invitations', invite);
}
