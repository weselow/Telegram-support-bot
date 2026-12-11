import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../client.js';
import { telegramConnectionRepository } from '../telegram-connection.repository.js';

vi.mock('../../client.js', () => ({ prisma: { $transaction: vi.fn() } }));

describe('telegram-connection.repository', () => {
  const linkedAt = new Date('2026-12-01');
  let connection: { groupId: bigint; groupLinkedAt: Date; status: string };
  let visitors: { id: string; topicId: number | null; cardMessageId: number | null }[];
  let failClear: boolean;
  let openDuringRelink: boolean;
  const findMany = vi.fn();
  const updateMany = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    connection = { groupId: -100n, groupLinkedAt: linkedAt, status: 'GROUP_LOST' };
    visitors = [
      { id: 'old', topicId: 42, cardMessageId: 43 },
      { id: 'empty', topicId: null, cardMessageId: null },
    ];
    failClear = false;
    openDuringRelink = false;
    vi.mocked(prisma.$transaction).mockImplementation((async (
      run: (tx: unknown) => Promise<unknown>
    ) => {
      let pending = { ...connection };
      const rows = visitors.map((visitor) => ({ ...visitor }));
      findMany.mockImplementation(() =>
        rows.filter((row) => row.topicId !== null).map(({ id, topicId }) => ({ id, topicId }))
      );
      updateMany.mockImplementation(
        ({
          where,
          data,
        }: {
          where: { OR: { id: string; topicId: number }[] };
          data: { topicId: null; cardMessageId: null };
        }) => {
          if (failClear) throw new Error('clear failed');
          for (const row of rows) {
            if (where.OR.some((old) => old.id === row.id && old.topicId === row.topicId))
              Object.assign(row, data);
          }
          return { count: 1 };
        }
      );
      const result = await run({
        telegramConnection: {
          findUnique: () => Promise.resolve(pending),
          update: ({ data }: { data: Partial<typeof connection> }) => {
            pending = { ...pending, ...data };
            if (openDuringRelink) {
              rows[0]!.topicId = 100;
              rows[0]!.cardMessageId = 101;
              rows[1]!.topicId = 200;
              rows[1]!.cardMessageId = 201;
            }
            return Promise.resolve(pending);
          },
        },
        user: { findMany, updateMany },
      });
      connection = pending;
      visitors = rows;
      return result;
    }) as never);
  });

  it('should relink the group and clear the topics in one transaction', async () => {
    failClear = true;
    await expect(
      telegramConnectionRepository.relinkGroup(7, {
        groupId: -200n,
        groupTitle: 'Новая',
        groupLinkedByTgUserId: 10n,
      })
    ).rejects.toThrow('clear failed');
    expect(connection).toMatchObject({ groupId: -100n, groupLinkedAt: linkedAt });
    expect(visitors[0]).toMatchObject({ topicId: 42, cardMessageId: 43 });
    failClear = false;
    const result = await telegramConnectionRepository.relinkGroup(7, {
      groupId: -200n,
      groupTitle: 'Новая',
      groupLinkedByTgUserId: 10n,
    });
    expect(connection.groupId).toBe(-200n);
    expect(visitors[0]).toMatchObject({ topicId: null, cardMessageId: null });
    expect(result.topics).toEqual([{ id: 'old', topicId: 42 }]);
    expect(result.previousStatus).toBe('GROUP_LOST');
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('should keep a topic opened in the new group while relinking', async () => {
    openDuringRelink = true;
    await telegramConnectionRepository.relinkGroup(7, {
      groupId: -200n,
      groupTitle: 'Новая',
      groupLinkedByTgUserId: 10n,
    });
    expect(visitors).toEqual([
      { id: 'old', topicId: 100, cardMessageId: 101 },
      { id: 'empty', topicId: 200, cardMessageId: 201 },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { projectId: 7, topicId: { not: null } },
      select: { id: true, topicId: true },
    });
  });

  it('should keep topics and link time when relinking the same group', async () => {
    const result = await telegramConnectionRepository.relinkGroup(7, {
      groupId: -100n,
      groupTitle: 'Та же',
      groupLinkedByTgUserId: 10n,
    });
    expect(result.topics).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(connection.groupLinkedAt).toBe(linkedAt);
  });
});
