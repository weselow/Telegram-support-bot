import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  userRepository,
  type LeadFilter,
  type LeadRow,
  type LeadState,
} from '../../../db/repositories/user.repository.js';
import { getProjectSettings } from '../../../services/project-settings.service.js';
import { formatDateTime } from '../../../utils/datetime.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

const LEADS_PATH = '/api/admin/projects/:projectId/leads';
const PAGE_SIZE = 50;
/** Дальше страниц не листают: защита от skip на миллионы строк */
const MAX_PAGE = 10_000;
const SEARCH_MAX_LENGTH = 100;
/** Наибольшее число строк в выгрузке */
const EXPORT_LIMIT = 10_000;
/** Номер посетителя — uuid; длиннее не бывает */
const LEAD_ID_MAX_LENGTH = 64;
const LEAD_STATES: readonly LeadState[] = ['all', 'new', 'handled'];

/** Лид в ответе API: даты — строки ISO, номер Telegram — строкой (BigInt) */
export interface LeadView {
  id: string;
  name: string | null;
  phone: string | null;
  tgUserId: string | null;
  tgUsername: string | null;
  sourceUrl: string | null;
  firstMessage: string | null;
  contactReceivedAt: string | null;
  handledAt: string | null;
  createdAt: string;
}

interface LeadQuery {
  filter: LeadFilter;
  page: number;
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin leads: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process leads request' },
  });
}

function refuse(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ success: false, error: { code, message } });
}

function isLeadState(value: string): value is LeadState {
  return (LEAD_STATES as readonly string[]).includes(value);
}

/** q, state и page из адреса; поле повторено, кривое или слишком длинное — null */
function parseLeadQuery(query: unknown): LeadQuery | null {
  const { q = '', state = 'all', page = '1' } = (query ?? {}) as Record<string, unknown>;
  if (typeof q !== 'string' || typeof state !== 'string' || typeof page !== 'string') {
    return null;
  }
  const search = q.trim();
  const pageNumber = /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 0;
  if (search.length > SEARCH_MAX_LENGTH || !isLeadState(state) || pageNumber > MAX_PAGE) {
    return null;
  }
  return pageNumber === 0 ? null : { filter: { search, state }, page: pageNumber };
}

function toLeadView(row: LeadRow): LeadView {
  return {
    id: row.id,
    name: row.tgFirstName,
    phone: row.phone,
    tgUserId: row.tgUserId === null ? null : row.tgUserId.toString(),
    tgUsername: row.tgUsername,
    sourceUrl: row.sourceUrl,
    firstMessage: row.messages[0]?.text ?? null,
    contactReceivedAt: row.contactReceivedAt?.toISOString() ?? null,
    handledAt: row.leadHandledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Ячейка CSV. Значение, с которого таблица начала бы формулу (= + - @ таб CR),
 * получает впереди апостроф; значение с разделителем, кавычкой или переводом
 * строки берётся в кавычки.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const CSV_HEADER = [
  'Имя',
  'Телефон',
  'Telegram',
  'Страница',
  'Первое сообщение',
  'Контакт появился',
  'Обработан',
];

function telegramOf(row: LeadRow): string {
  if (row.tgUsername) {
    return `https://t.me/${row.tgUsername}`;
  }
  return row.tgUserId === null ? '' : row.tgUserId.toString();
}

/** CSV для Excel: BOM, разделитель «;», строки через CRLF, время — в зоне проекта */
function leadsCsv(rows: LeadRow[], timeZone: string): string {
  const time = (date: Date | null) => (date ? formatDateTime(date, timeZone) : '');
  const lines = rows.map((row) =>
    [
      row.tgFirstName ?? '',
      row.phone ?? '',
      telegramOf(row),
      row.sourceUrl ?? '',
      row.messages[0]?.text ?? '',
      time(row.contactReceivedAt),
      time(row.leadHandledAt),
    ]
      .map(csvCell)
      .join(';')
  );
  return `\uFEFF${[CSV_HEADER.join(';'), ...lines].join('\r\n')}\r\n`;
}

function refuseQuery(reply: FastifyReply, projectId: number) {
  logger.info({ projectId }, 'Admin leads rejected: invalid query');
  return refuse(reply, 400, 'INVALID_LEADS_QUERY', 'Leads query is invalid');
}

/** GET ?q=&state=all|new|handled&page= — страница лидов проекта */
async function listLeads(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  const query = parseLeadQuery(request.query);
  if (!query) {
    return refuseQuery(reply, id);
  }
  try {
    const { rows, total } = await userRepository.findLeadPage(id, query.filter, {
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    const leads = rows.map(toLeadView);
    return await reply.send({
      success: true,
      data: { leads, total, page: query.page, pageSize: PAGE_SIZE },
    });
  } catch (error) {
    return failInternal(reply, error, 'listLeads', id);
  }
}

/** GET leads.csv ?q=&state= — выгрузка лидов проекта по тому же отбору, что на экране */
async function exportLeads(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  const query = parseLeadQuery(request.query);
  if (!query) {
    return refuseQuery(reply, id);
  }
  try {
    const [rows, settings] = await Promise.all([
      userRepository.findLeadsForExport(id, query.filter, EXPORT_LIMIT),
      getProjectSettings(id),
    ]);
    logger.info(
      { projectId: id, count: rows.length, truncated: rows.length === EXPORT_LIMIT },
      'Admin leads exported'
    );
    return await reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="leads-${String(id)}.csv"`)
      .send(leadsCsv(rows, settings.timezone));
  } catch (error) {
    return failInternal(reply, error, 'exportLeads', id);
  }
}

function leadIdParam(request: FastifyRequest): string | null {
  const { leadId } = request.params as { leadId?: unknown };
  return typeof leadId === 'string' && leadId.length <= LEAD_ID_MAX_LENGTH ? leadId : null;
}

function handledFlag(body: unknown): boolean | null {
  if (typeof body !== 'object' || body === null || !('handled' in body)) {
    return null;
  }
  return typeof body.handled === 'boolean' ? body.handled : null;
}

/** PUT leads/:leadId/handled { handled } — отметить лид обработанным или снять отметку */
async function putHandled(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  const leadId = leadIdParam(request);
  if (leadId === null) {
    return refuse(reply, 404, 'LEAD_NOT_FOUND', 'Lead not found');
  }
  const handled = handledFlag(request.body);
  if (handled === null) {
    return refuse(reply, 400, 'INVALID_LEAD_HANDLED', 'Field handled must be true or false');
  }
  const handledAt = handled ? new Date() : null;
  try {
    const changed = await userRepository.setLeadHandled(id, leadId, handledAt);
    if (!changed) {
      logger.info({ projectId: id, leadId }, 'Admin lead not found in project');
      return await refuse(reply, 404, 'LEAD_NOT_FOUND', 'Lead not found');
    }
    logger.info({ projectId: id, leadId, handled }, 'Admin lead handled mark changed');
    return await reply.send({
      success: true,
      data: { id: leadId, handledAt: handledAt?.toISOString() ?? null },
    });
  } catch (error) {
    return failInternal(reply, error, 'setLeadHandled', id);
  }
}

/** Лиды проекта; регистрируется в области проекта (за requireAdminProject) */
export function adminLeadsRoutes(scope: FastifyInstance): void {
  scope.get(LEADS_PATH, listLeads);
  scope.get(`${LEADS_PATH}.csv`, exportLeads);
  scope.put(`${LEADS_PATH}/:leadId/handled`, putHandled);
}
