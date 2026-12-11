import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  ProjectEvent,
  ProjectEventKind,
  ProjectEventSeverity,
} from '../../../generated/prisma/client.js';
import { resolveProjectSettings } from '../../../config/settings.js';
import { captureError } from '../../../config/sentry.js';
import {
  projectEventRepository,
  type ProjectEventQuery,
} from '../../../db/repositories/project-event.repository.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

const LOGS_PATH = '/api/admin/projects/:projectId/logs';
const PAGE_SIZE = 20;
/** Дальше страниц не листают: защита от skip на миллионы строк */
const MAX_PAGE = 10_000;
const SEVERITIES: readonly ProjectEventSeverity[] = ['INFO', 'WARNING', 'ERROR'];
const KINDS: readonly ProjectEventKind[] = ['BOT', 'GROUP', 'WIDGET', 'DELIVERY', 'SETTINGS'];
const PERIODS: readonly LogPeriod[] = ['today', '7d', '30d'];
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** today — с полуночи в поясе проекта; 7d и 30d — столько суток назад от сейчас */
export type LogPeriod = 'today' | '7d' | '30d';

/** Запись журнала в ответе API; время — строкой ISO */
export interface LogView {
  id: string;
  severity: ProjectEventSeverity;
  kind: ProjectEventKind;
  /** Вид ошибки или события: по нему сворачиваются повторы и ищется подсказка */
  code: string;
  message: string;
  /** Сколько раз событие повторилось подряд */
  repeatCount: number;
  lastOccurredAt: string;
  /** Обращение, к которому относится запись; null — запись не про обращение */
  userId: string | null;
}

interface LogQuery {
  /** null — любая важность */
  severity: ProjectEventSeverity | null;
  /** null — любой вид */
  kind: ProjectEventKind | null;
  period: LogPeriod;
  page: number;
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin logs: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process logs request' },
  });
}

function refuse(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ success: false, error: { code, message } });
}

function isPeriod(value: string): value is LogPeriod {
  return (PERIODS as readonly string[]).includes(value);
}

/** Значение отбора из адреса: пустая строка — null («все»); неверное значение — undefined */
function filterValue<T extends string>(value: string, allowed: readonly T[]): T | null | undefined {
  if (value === '') {
    return null;
  }
  return (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

/** Номер страницы из адреса: целое положительное без ведущих нулей и не дальше MAX_PAGE; иначе 0 */
function pageNumber(page: string): number {
  const number = /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 0;
  return number > MAX_PAGE ? 0 : number;
}

/** severity, kind, period и page из адреса; пустые severity и kind — «все»; кривое поле — null */
function parseLogQuery(query: unknown): LogQuery | null {
  const { severity = '', kind = '', period = '30d', page = '1' } = (query ?? {}) as Record<
    string,
    unknown
  >;
  if (
    typeof severity !== 'string' ||
    typeof kind !== 'string' ||
    typeof period !== 'string' ||
    typeof page !== 'string'
  ) {
    return null;
  }
  const severityFilter = filterValue(severity, SEVERITIES);
  const kindFilter = filterValue(kind, KINDS);
  const number = pageNumber(page);
  if (severityFilter === undefined || kindFilter === undefined || !isPeriod(period) || number === 0) {
    return null;
  }
  return { severity: severityFilter, kind: kindFilter, period, page: number };
}

/** Время на часах пояса timeZone в момент date, записанное как если бы это был UTC */
function wallClock(timeZone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const field = (type: Intl.DateTimeFormatPart['type']): number =>
    Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(
    field('year'),
    field('month') - 1,
    field('day'),
    field('hour'),
    field('minute'),
    field('second')
  );
}

/** Смещение пояса в момент date: насколько часы пояса уходят от UTC */
function zoneOffset(timeZone: string, date: Date): number {
  return wallClock(timeZone, date) - date.getTime();
}

/** Полночь суток, в котором стоит now, по поясу timeZone — как момент времени */
function startOfDayIn(timeZone: string, now: Date): Date {
  const local = new Date(wallClock(timeZone, now));
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // Смещение берём на самой полуночи, а не на сейчас: под полуночью может быть
  // переход летнего времени. Второй шаг уточняет смещение на найденном моменте
  const firstGuess = midnight - zoneOffset(timeZone, new Date(midnight));
  return new Date(midnight - zoneOffset(timeZone, new Date(firstGuess)));
}

/** С какого момента показывать журнал */
function periodStart(period: LogPeriod, timeZone: string, now: Date): Date {
  if (period === 'today') {
    return startOfDayIn(timeZone, now);
  }
  return new Date(now.getTime() - (period === '7d' ? 7 : 30) * MS_PER_DAY);
}

function toLogView(row: ProjectEvent): LogView {
  return {
    id: row.id,
    severity: row.severity,
    kind: row.kind,
    code: row.code,
    message: row.message,
    repeatCount: row.repeatCount,
    lastOccurredAt: row.lastOccurredAt.toISOString(),
    userId: row.userId,
  };
}

function repositoryQuery(query: LogQuery, since: Date): ProjectEventQuery {
  const options: ProjectEventQuery = {
    since,
    page: { skip: (query.page - 1) * PAGE_SIZE, take: PAGE_SIZE },
  };
  if (query.severity !== null) {
    options.severity = query.severity;
  }
  if (query.kind !== null) {
    options.kind = query.kind;
  }
  return options;
}

/** GET ?severity=INFO|WARNING|ERROR&kind=BOT|GROUP|WIDGET|DELIVERY|SETTINGS&period=today|7d|30d&page= — страница журнала проекта */
async function listLogs(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const query = parseLogQuery(request.query);
  if (!query) {
    logger.info({ projectId: project.id }, 'Admin logs rejected: invalid query');
    return refuse(reply, 400, 'INVALID_LOGS_QUERY', 'Logs query is invalid');
  }
  try {
    const timezone = resolveProjectSettings(project).timezone;
    const since = periodStart(query.period, timezone, new Date());
    const [page, errorCount] = await Promise.all([
      projectEventRepository.findPage(project.id, repositoryQuery(query, since)),
      projectEventRepository.countErrorsSince(project.id, since),
    ]);
    return await reply.send({
      success: true,
      data: {
        items: page.rows.map(toLogView),
        total: page.total,
        page: query.page,
        pageSize: PAGE_SIZE,
        errorCount,
        timezone,
      },
    });
  } catch (error) {
    return failInternal(reply, error, 'listLogs', project.id);
  }
}

/** Журнал проекта; регистрируется в области проекта (за requireAdminProject) */
export function adminLogsRoutes(scope: FastifyInstance): void {
  scope.get(LOGS_PATH, listLogs);
}
