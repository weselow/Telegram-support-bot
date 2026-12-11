import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows: Array<{ id: number; projectId: number; code: string; lastOccurredAt: Date; repeatCount: number }> = [];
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
};
vi.mock('../../client.js', () => ({ prisma: { $transaction: (fn: (tx: { projectEvent: typeof projectEvent }) => Promise<void>) => fn({ projectEvent }) } }));

import { projectEventRepository } from '../project-event.repository.js';

const event = { kind: 'DELIVERY' as const, code: 'DELIVERY_FAILED', severity: 'ERROR' as const, message: 'Не удалось доставить сообщение.' };

describe('project-event.repository', () => {
  beforeEach(() => { rows.length = 0; vi.clearAllMocks(); });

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
