import type { MessageMap } from '../../../generated/prisma/client.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  userRepository,
  type TicketFilter,
  type TicketRow,
} from '../../../db/repositories/user.repository.js';
import { messageRepository } from '../../../db/repositories/message.repository.js';
import { resendMessage } from '../../../services/resend.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

const TICKETS_PATH = '/api/admin/projects/:projectId/tickets';
const MESSAGE_RESEND_PATH = '/api/admin/projects/:projectId/messages/:messageId/resend';
const PAGE_SIZE = 20;
/** Дальше страниц не листают: защита от skip на миллионы строк */
const MAX_PAGE = 10_000;
const SEARCH_MAX_LENGTH = 100;
/** Номера обращения и сообщения — uuid; длиннее не бывают */
const ID_MAX_LENGTH = 64;
/** Столько последних записей переписки отдаётся на экран */
const HISTORY_LIMIT = 500;
const STATUSES: readonly TicketFilter['status'][] = [
  'all',
  'NEW',
  'IN_PROGRESS',
  'WAITING_CLIENT',
  'CLOSED',
];

/** Доставка в группу: доставлено (и старые записи без отметки), отправляется, не доставлено */
export type DeliveryView = 'delivered' | 'pending' | 'failed';

/** Обращение в списке; номер Telegram — строкой (BigInt), даты — строками ISO */
export interface TicketView {
  id: string;
  name: string | null;
  phone: string | null;
  tgUserId: string | null;
  tgUsername: string | null;
  sourceUrl: string | null;
  status: string;
  firstMessage: string | null;
  messageCount: number;
  delivery: DeliveryView;
  createdAt: string;
}

/** Сообщение переписки; заметка для своих — isInternal, вложение — по адресу mediaUrl */
export interface TicketMessageView {
  id: string;
  direction: 'USER_TO_SUPPORT' | 'SUPPORT_TO_USER';
  channel: string;
  text: string;
  mediaType: string | null;
  mediaUrl: string | null;
  mediaDuration: number | null;
  delivery: DeliveryView;
  deliveryError: string | null;
  /** Когда сообщение стало «доставляется» (ISO); null — неизвестно, у старых записей */
  deliveryStartedAt: string | null;
  isInternal: boolean;
  authorName: string | null;
  createdAt: string;
}

interface TicketQuery {
  filter: TicketFilter;
  page: number;
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin tickets: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process tickets request' },
  });
}

function refuse(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ success: false, error: { code, message } });
}

function isStatus(value: string): value is TicketFilter['status'] {
  return (STATUSES as readonly string[]).includes(value);
}

/** q, status, undelivered и page из адреса; поле повторено, кривое или слишком длинное — null */
function parseTicketQuery(query: unknown): TicketQuery | null {
  const { q = '', status = 'all', undelivered = '', page = '1' } = (query ?? {}) as Record<
    string,
    unknown
  >;
  if (
    typeof q !== 'string' ||
    typeof status !== 'string' ||
    typeof undelivered !== 'string' ||
    typeof page !== 'string'
  ) {
    return null;
  }
  const search = q.trim();
  const pageNumber = /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 0;
  if (
    search.length > SEARCH_MAX_LENGTH ||
    !isStatus(status) ||
    (undelivered !== '' && undelivered !== '1') ||
    pageNumber === 0 ||
    pageNumber > MAX_PAGE
  ) {
    return null;
  }
  return { filter: { search, status, undeliveredOnly: undelivered === '1' }, page: pageNumber };
}

function deliveryOf(status: MessageMap['deliveryStatus']): DeliveryView {
  if (status === 'FAILED') {
    return 'failed';
  }
  return status === 'PENDING' ? 'pending' : 'delivered';
}

function toTicketView(
  row: TicketRow,
  counts: { failed: number; pending: number } | undefined
): TicketView {
  let delivery: DeliveryView = 'delivered';
  if (counts && counts.failed > 0) {
    delivery = 'failed';
  } else if (counts && counts.pending > 0) {
    delivery = 'pending';
  }
  return {
    id: row.id,
    name: row.tgFirstName,
    phone: row.phone,
    tgUserId: row.tgUserId === null ? null : row.tgUserId.toString(),
    tgUsername: row.tgUsername,
    sourceUrl: row.sourceUrl,
    status: row.status,
    firstMessage: row.messages[0]?.text ?? null,
    messageCount: row._count.messages,
    delivery,
    createdAt: row.createdAt.toISOString(),
  };
}

function toMessageView(record: MessageMap, projectId: number): TicketMessageView {
  return {
    id: record.id,
    direction: record.direction,
    channel: record.channel,
    text: record.text ?? '',
    mediaType: record.mediaType,
    mediaUrl:
      record.mediaFileId === null
        ? null
        : `/api/admin/projects/${String(projectId)}/media/${encodeURIComponent(record.mediaFileId)}`,
    mediaDuration: record.mediaDuration,
    delivery: deliveryOf(record.deliveryStatus),
    deliveryError: record.deliveryError,
    deliveryStartedAt: record.deliveryStartedAt?.toISOString() ?? null,
    isInternal: record.isInternal,
    authorName: record.authorName,
    createdAt: record.createdAt.toISOString(),
  };
}

function idParam(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_MAX_LENGTH
    ? value
    : null;
}

/** GET ?q=&status=all|NEW|IN_PROGRESS|WAITING_CLIENT|CLOSED&undelivered=1&page= — страница обращений проекта */
async function listTickets(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  const query = parseTicketQuery(request.query);
  if (!query) {
    logger.info({ projectId: id }, 'Admin tickets rejected: invalid query');
    return refuse(reply, 400, 'INVALID_TICKETS_QUERY', 'Tickets query is invalid');
  }
  try {
    const { rows, total } = await userRepository.findTicketPage(id, query.filter, {
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    const [counts, undelivered] = await Promise.all([
      messageRepository.countUndeliveredByUsers(rows.map((row) => row.id)),
      messageRepository.countFailedInProject(id),
    ]);
    const tickets = rows.map((row) => toTicketView(row, counts.get(row.id)));
    return await reply.send({
      success: true,
      data: { tickets, total, page: query.page, pageSize: PAGE_SIZE, undelivered },
    });
  } catch (error) {
    return failInternal(reply, error, 'listTickets', id);
  }
}

/** GET tickets/:ticketId — обращение и его переписка, заметки для своих отмечены isInternal */
async function getTicket(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const ticketId = idParam((request.params as { ticketId?: unknown }).ticketId);
  if (ticketId === null) {
    return refuse(reply, 404, 'TICKET_NOT_FOUND', 'Ticket not found');
  }
  try {
    const ticket = await userRepository.findTicketInProject(project.id, ticketId);
    if (!ticket) {
      logger.info({ projectId: project.id, ticketId }, 'Admin ticket not found in project');
      return await refuse(reply, 404, 'TICKET_NOT_FOUND', 'Ticket not found');
    }
    const records = await messageRepository.findAdminHistory(ticket.id, HISTORY_LIMIT);
    const counts = await messageRepository.countUndeliveredByUsers([ticket.id]);
    const visible = records.filter((record) => !record.isInternal);
    return await reply.send({
      success: true,
      data: {
        ticket: {
          ...toTicketView(
            { ...ticket, messages: [{ text: visible[0]?.text ?? null }], _count: { messages: visible.length } },
            counts.get(ticket.id)
          ),
          hasTopic: ticket.topicId !== null,
        },
        messages: records.map((record) => toMessageView(record, project.id)),
        truncated: records.length === HISTORY_LIMIT,
      },
    });
  } catch (error) {
    return failInternal(reply, error, 'getTicket', project.id);
  }
}

const RESEND_REFUSALS = {
  not_found: { status: 404, code: 'MESSAGE_NOT_FOUND', message: 'Message not found' },
  not_failed: { status: 409, code: 'MESSAGE_NOT_FAILED', message: 'Message is not marked as failed' },
  not_restorable: {
    status: 409,
    code: 'MESSAGE_NOT_RESTORABLE',
    message: 'Message cannot be resent from its record',
  },
} as const;

/** POST messages/:messageId/resend — отправить снова недоставленное сообщение проекта */
async function resend(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const messageId = idParam((request.params as { messageId?: unknown }).messageId);
  if (messageId === null) {
    return refuse(reply, 404, 'MESSAGE_NOT_FOUND', 'Message not found');
  }
  try {
    const result = await resendMessage(project.id, messageId);
    if (result.status === 'skipped') {
      const { status, code, message } = RESEND_REFUSALS[result.reason];
      return await refuse(reply, status, code, message);
    }
    logger.info({ projectId: project.id, messageId, status: result.status }, 'Admin message resent');
    return await reply.send({
      success: true,
      data: { status: result.status, message: toMessageView(result.record, project.id) },
    });
  } catch (error) {
    return failInternal(reply, error, 'resendMessage', project.id);
  }
}

/** Обращения проекта; регистрируется в области проекта (за requireAdminProject) */
export function adminTicketsRoutes(scope: FastifyInstance): void {
  scope.get(TICKETS_PATH, listTickets);
  scope.get(`${TICKETS_PATH}/:ticketId`, getTicket);
  scope.post(MESSAGE_RESEND_PATH, resend);
}
