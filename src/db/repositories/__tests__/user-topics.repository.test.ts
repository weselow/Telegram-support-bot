import { describe, expect, it, vi } from 'vitest';
import { prisma } from '../../client.js';
import { userRepository } from '../user.repository.js';

vi.mock('../../client.js', () => {
  const user = { findMany: vi.fn(), updateMany: vi.fn() };
  return {
    prisma: {
      user,
      $transaction: vi.fn(async (run: (tx: { user: typeof user }) => Promise<unknown>) =>
        run({ user })
      ),
    },
  };
});

describe('user.repository', () => {
  it('should clear only the project topics and cards and return the old timer addresses', async () => {
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ id: 'visitor', topicId: 42 }] as never);
    const topics = await userRepository.clearTopics(7);
    expect(topics).toEqual([{ id: 'visitor', topicId: 42 }]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { projectId: 7, topicId: { not: null } },
      select: { id: true, topicId: true },
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { projectId: 7 },
      data: { topicId: null, cardMessageId: null },
    });
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});
