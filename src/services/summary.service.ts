import { Prisma, type Project } from '../generated/prisma/client.js';
import { resolveProjectSettings } from '../config/settings.js';
import { prisma } from '../db/client.js';
import { messageRepository } from '../db/repositories/message.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { logger } from '../utils/logger.js';
import { getWidgetPresence } from './widget-presence.service.js';

export type SummaryPeriod = '7d' | '30d';
interface SummaryWindow {
  projectId: number;
  from: Date;
  previousFrom: Date;
  previousUntil: Date;
  until: Date;
  timezone: string;
}
interface SummaryCounts {
  tickets: number;
  newLeads: number;
  previousTickets: number;
  previousNewLeads: number;
  avgFirstReplySeconds: number | null;
  answeredBeforeReminderShare: number | null;
}
interface SummaryDay { date: string; tickets: number }

/** Сдвиг пояса относительно UTC в миллисекундах на момент at. */
function zoneOffsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at));
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(at / 1000) * 1000;
}

/** Полночь по поясу проекта за daysBack суток до суток, в которые попадает now. */
function zonedMidnight(now: Date, timeZone: string, daysBack: number): Date {
  const local = new Date(now.getTime() + zoneOffsetMs(now.getTime(), timeZone));
  const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysBack);
  const first = guess - zoneOffsetMs(guess, timeZone);
  return new Date(guess - zoneOffsetMs(first, timeZone));
}

/** Подсчёты в базе: ответ после первого вопроса, заметки для своих не участвуют. */
async function countSummary(window: SummaryWindow): Promise<SummaryCounts> {
  const { projectId, from, previousFrom, previousUntil, until } = window;
  const [counts] = await prisma.$queryRaw<SummaryCounts[]>(Prisma.sql`
    WITH project_users AS (
      SELECT id, created_at, COALESCE(contact_received_at, created_at) AS contact_at,
             (phone IS NOT NULL OR tg_user_id IS NOT NULL) AS has_contact
      FROM users WHERE project_id = ${projectId}
    ), first_questions AS (
      SELECT u.id, MIN(m.created_at) AS question_at
      FROM project_users u JOIN messages_map m ON m.user_id = u.id
      WHERE u.created_at >= ${from} AND u.created_at < ${until}
        AND m.direction = 'USER_TO_SUPPORT' AND m.is_internal = false
      GROUP BY u.id
    ), first_replies AS (
      SELECT q.id, q.question_at, MIN(m.created_at) AS reply_at
      FROM first_questions q JOIN messages_map m ON m.user_id = q.id
      WHERE m.direction = 'SUPPORT_TO_USER' AND m.is_internal = false
        AND m.created_at > q.question_at AND m.created_at < ${until}
      GROUP BY q.id, q.question_at
    )
    SELECT
      (SELECT COUNT(*)::int FROM project_users WHERE created_at >= ${from} AND created_at < ${until}) AS tickets,
      (SELECT COUNT(*)::int FROM project_users WHERE has_contact AND contact_at >= ${from} AND contact_at < ${until}) AS "newLeads",
      (SELECT COUNT(*)::int FROM project_users WHERE created_at >= ${previousFrom} AND created_at < ${previousUntil}) AS "previousTickets",
      (SELECT COUNT(*)::int FROM project_users WHERE has_contact AND contact_at >= ${previousFrom} AND contact_at < ${previousUntil}) AS "previousNewLeads",
      AVG(EXTRACT(EPOCH FROM ((r.reply_at AT TIME ZONE 'UTC') - (r.question_at AT TIME ZONE 'UTC'))))::float8 AS "avgFirstReplySeconds",
      AVG(CASE WHEN EXISTS (
        SELECT 1 FROM ticket_events e WHERE e.user_id = r.id
          AND e.event_type = 'SLA_REMINDER' AND e.created_at < r.reply_at
      ) THEN 0.0 ELSE 1.0 END)::float8 AS "answeredBeforeReminderShare"
    FROM first_replies r
  `);
  if (!counts) throw new Error('База не вернула подсчёты сводки');
  return counts;
}

/** Полные даты, включая дни без обращений. В Prisma даты хранятся как UTC без зоны. */
async function summaryDays(window: SummaryWindow): Promise<SummaryDay[]> {
  const { projectId, from, until, timezone } = window;
  return prisma.$queryRaw<SummaryDay[]>(Prisma.sql`
    WITH counts AS (
      SELECT (created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date AS day, COUNT(*)::int AS tickets
      FROM users WHERE project_id = ${projectId} AND created_at >= ${from} AND created_at < ${until}
      GROUP BY day
    ), dates AS (
      SELECT generate_series(
        (${from}::timestamp AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date::timestamp,
        ((${until}::timestamp - interval '1 millisecond') AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date::timestamp,
        interval '1 day'
      )::date AS day
    )
    SELECT to_char(dates.day, 'YYYY-MM-DD') AS date, COALESCE(counts.tickets, 0)::int AS tickets
    FROM dates LEFT JOIN counts USING (day) ORDER BY dates.day
  `);
}

/** Отметка виджета второстепенна: сбой Redis не роняет сводку. */
async function getWidgetPresenceSafe(projectId: number): Promise<Awaited<ReturnType<typeof getWidgetPresence>>> {
  try {
    return await getWidgetPresence(projectId);
  } catch (error) {
    logger.warn({ err: error, projectId }, 'Summary: widget presence unavailable');
    return null;
  }
}

/** Сводка проверенного проекта за последние 7 или 30 суток; верхняя граница не входит. */
export async function getSummary(project: Project, period: SummaryPeriod, now = new Date()) {
  const timezone = resolveProjectSettings(project).timezone;
  const length = period === '7d' ? 7 : 30;
  const from = zonedMidnight(now, timezone, length - 1);
  const previousFrom = zonedMidnight(now, timezone, length * 2 - 1);
  const window: SummaryWindow = {
    projectId: project.id, timezone, until: now, from, previousFrom,
    // Прошлый период той же длины и до того же часа: иначе утром неполные сутки сравниваются с полными.
    previousUntil: new Date(previousFrom.getTime() + (now.getTime() - from.getTime())),
  };
  const [counts, days, openCounts, undelivered, connection, presence, events] = await Promise.all([
    countSummary(window), summaryDays(window), userRepository.countOpenByProject([project.id]),
    messageRepository.countFailedInProject(project.id),
    prisma.telegramConnection.findUnique({ where: { projectId: project.id }, select: { status: true, statusChangedAt: true } }),
    getWidgetPresenceSafe(project.id),
    prisma.projectEvent.findMany({ where: { projectId: project.id }, orderBy: [{ lastOccurredAt: 'desc' }, { id: 'asc' }], take: 5 }),
  ]);
  return {
    period, timezone, tickets: counts.tickets, newLeads: counts.newLeads,
    openNow: openCounts.get(project.id) ?? 0, undelivered,
    avgFirstReplySeconds: counts.avgFirstReplySeconds,
    answeredBeforeReminderShare: counts.answeredBeforeReminderShare,
    previous: { tickets: counts.previousTickets, newLeads: counts.previousNewLeads }, days,
    connection: connection ? { status: connection.status, statusChangedAt: connection.statusChangedAt?.toISOString() ?? null } : null,
    widget: { lastSeenAt: presence?.at ?? null },
    lastEvents: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString(), lastOccurredAt: event.lastOccurredAt.toISOString() })),
  };
}
