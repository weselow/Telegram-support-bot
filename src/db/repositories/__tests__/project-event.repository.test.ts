import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectEvent } from '../../../generated/prisma/client.js';

const { rows, projectEvent } = vi.hoisted(() => {
  type Row = { id: number; projectId: number; code: string; lastOccurredAt: Date; repeatCount: number };
  const rows: Row[] = [];
  const projectEvent = {
    findFirst: vi.fn(({ where }: { where: { projectId: number; code: string; lastOccurredAt: { gte: Date } } }) =>
      rows.find((row) => row.projectId === where.projectId && row.code === where.code && row.lastOccurredAt >= where.lastOccurredAt.gte) ?? null),
    update: vi.fn(({ where, data }: { where: { id: number }; data: { lastOccurredAt: Date } }) => {
      const row = rows.find((item) => item.id === where.id);
      if (row) { row.repeatCount += 1; row.lastOccurredAt = data.lastOccurredAt; }
    }),
    create: vi.fn(({ data }: { data: { projectId: number; code: string; lastOccurredAt: Date } }) => {
      rows.push({ id: rows.length + 1, projectId: data.projectId, code: data.code, lastOccurredAt: data.lastOccurredAt, repeatCount: 1 });
    }),
    findMany: vi.fn(),
    count: vi.fn(),
  };
  return { rows, projectEvent };
});
vi.mock('../../client.js', () => ({
  prisma: {
    // record передаёт функцию с транзакцией, findPage — массив запросов
    $transaction: (queries: unknown) =>
      typeof queries === 'function' ? queries({ projectEvent }) : Promise.all(queries as Promise<unknown>[]),
    projectEvent,
  },
}));

import { projectEventRepository } from '../project-event.repository.js';

const event = { kind: 'DELIVERY' as const, code: 'DELIVERY_FAILED', severity: 'ERROR' as const, message: 'Не удалось доставить сообщение.' };
const SINCE = new Date('2026-12-01T00:00:00Z');
const NEWEST_FIRST = [{ lastOccurredAt: 'desc' }, { id: 'asc' }];

function row(overrides: Partial<ProjectEvent> = {}): ProjectEvent {
  return {
    id: 'e-1',
    projectId: 7,
    severity: 'ERROR',
    kind: 'DELIVERY',
    code: 'DELIVERY_FAILED',
    message: 'Не удалось доставить сообщение.',
    userId: null,
    repeatCount: 1,
    createdAt: new Date('2026-12-10T10:00:00Z'),
    lastOccurredAt: new Date('2026-12-10T10:30:00Z'),
    ...overrides,
  };
}

describe('project-event.repository', () => {
  beforeEach(() => {
    rows.length = 0;
    vi.clearAllMocks();
    projectEvent.findMany.mockResolvedValue([]);
    projectEvent.count.mockResolvedValue(0);
  });

  describe('record', () => {
    it('should fold a repeated event into one row with a higher repeatCount', async () => {
      await projectEventRepository.record(7, event, new Date('2026-12-11T10:00:00Z'));
      await projectEventRepository.record(7, event, new Date('2026-12-11T10:30:00Z'));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.repeatCount).toBe(2);
    });

    it('should create a new row when the same event comes after the window', async () => {
      await projectEventRepository.record(7, event, new Date('2026-12-11T10:00:00Z'));
      await projectEventRepository.record(7, event, new Date('2026-12-11T11:01:00Z'));
      expect(rows).toHaveLength(2);
    });
  });

  describe('findPage', () => {
    it('should return events of the project newest first', async () => {
      projectEvent.findMany.mockResolvedValue([row(), row({ id: 'e-2' })]);

      const page = await projectEventRepository.findPage(7, { since: SINCE, page: { skip: 20, take: 20 } });

      expect(page).toEqual({ rows: [row(), row({ id: 'e-2' })], total: 0 });
      expect(projectEvent.findMany).toHaveBeenCalledWith({
        where: { projectId: 7, lastOccurredAt: { gte: SINCE } },
        orderBy: NEWEST_FIRST,
        skip: 20,
        take: 20,
      });
    });

    it('should not show events of another project', async () => {
      await projectEventRepository.findPage(7, { since: SINCE, page: { skip: 0, take: 20 } });

      const own = { projectId: 7, lastOccurredAt: { gte: SINCE } };
      expect(projectEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: own }));
      expect(projectEvent.count).toHaveBeenCalledWith({ where: own });
    });

    it('should filter by severity, kind and period', async () => {
      await projectEventRepository.findPage(7, {
        severity: 'WARNING',
        kind: 'DELIVERY',
        since: SINCE,
        page: { skip: 0, take: 20 },
      });

      const where = {
        projectId: 7,
        severity: 'WARNING',
        kind: 'DELIVERY',
        lastOccurredAt: { gte: SINCE },
      };
      expect(projectEvent.findMany).toHaveBeenCalledWith({ where, orderBy: NEWEST_FIRST, skip: 0, take: 20 });
      expect(projectEvent.count).toHaveBeenCalledWith({ where });
    });

    it('should return an empty page beyond the total', async () => {
      projectEvent.count.mockResolvedValue(25);

      const page = await projectEventRepository.findPage(7, { since: SINCE, page: { skip: 40, take: 20 } });

      expect(page).toEqual({ rows: [], total: 25 });
    });
  });

  describe('countErrorsSince', () => {
    it('should count only errors of the project since the moment', async () => {
      projectEvent.count.mockResolvedValue(3);

      await expect(projectEventRepository.countErrorsSince(7, SINCE)).resolves.toBe(3);
      expect(projectEvent.count).toHaveBeenCalledWith({
        where: { projectId: 7, severity: 'ERROR', lastOccurredAt: { gte: SINCE } },
      });
    });
  });
});
