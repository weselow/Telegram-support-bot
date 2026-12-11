import type { Prisma, ProjectEvent, ProjectEventKind, ProjectEventSeverity } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface ProjectEventData {
  kind: ProjectEventKind;
  severity: ProjectEventSeverity;
  code: string;
  message: string;
  userId?: string;
}

/** Отбор страницы журнала: важность и вид — любые, если не заданы */
export interface ProjectEventQuery {
  severity?: ProjectEventSeverity;
  kind?: ProjectEventKind;
  /** С какого момента показывать записи (включительно) */
  since: Date;
  page: { skip: number; take: number };
}

/** Страница журнала и общее число подходящих под отбор записей */
export interface ProjectEventPage {
  rows: ProjectEvent[];
  total: number;
}

const NEWEST_FIRST: Prisma.ProjectEventOrderByWithRelationInput[] = [
  { lastOccurredAt: 'desc' },
  { id: 'asc' },
];

/** Условие отбора записей журнала; projectId — только из проверенного проекта */
function eventWhere(projectId: number, query: ProjectEventQuery): Prisma.ProjectEventWhereInput {
  return {
    projectId,
    lastOccurredAt: { gte: query.since },
    ...(query.severity === undefined ? {} : { severity: query.severity }),
    ...(query.kind === undefined ? {} : { kind: query.kind }),
  };
}

export const projectEventRepository = {
  async record(projectId: number, data: ProjectEventData, now = new Date()): Promise<void> {
    const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
    await prisma.$transaction(async (tx) => {
      const previous = await tx.projectEvent.findFirst({
        where: { projectId, code: data.code, lastOccurredAt: { gte: windowStart } },
        orderBy: { lastOccurredAt: 'desc' },
      });
      if (previous) {
        await tx.projectEvent.update({
          where: { id: previous.id },
          data: { repeatCount: { increment: 1 }, lastOccurredAt: now },
        });
      } else {
        await tx.projectEvent.create({ data: { projectId, ...data, lastOccurredAt: now } });
      }
    });
  },

  async deleteOlderThan(cutoff: Date): Promise<number> {
    const result = await prisma.projectEvent.deleteMany({ where: { lastOccurredAt: { lt: cutoff } } });
    return result.count;
  },

  /** Страница журнала проекта по отбору, свежие сверху, и общее число подходящих */
  async findPage(projectId: number, query: ProjectEventQuery): Promise<ProjectEventPage> {
    const where = eventWhere(projectId, query);
    const [rows, total] = await prisma.$transaction([
      prisma.projectEvent.findMany({
        where,
        orderBy: NEWEST_FIRST,
        skip: query.page.skip,
        take: query.page.take,
      }),
      prisma.projectEvent.count({ where }),
    ]);
    return { rows, total };
  },

  /** Сколько ошибок проекта с момента since — для подписи и предупреждения журнала */
  async countErrorsSince(projectId: number, since: Date): Promise<number> {
    return prisma.projectEvent.count({
      where: { projectId, severity: 'ERROR', lastOccurredAt: { gte: since } },
    });
  },
};
