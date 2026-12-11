import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../client.js';
import { messageRepository } from '../message.repository.js';

vi.mock('../../client.js', () => ({ prisma: { messageMap: { findMany: vi.fn() } } }));

describe('message.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should select only failed visitor messages after the break, from oldest to newest', async () => {
    const brokenAt = new Date('2026-12-11T10:00:00Z');
    const now = new Date('2026-12-11T12:00:00Z');
    await messageRepository.findResendCandidates(7, brokenAt, now);
    expect(prisma.messageMap.findMany).toHaveBeenCalledWith({
      where: {
        user: { projectId: 7 },
        direction: 'USER_TO_SUPPORT',
        deliveryStatus: 'FAILED',
        isInternal: false,
        createdAt: { gte: brokenAt },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
  });

  it('should skip messages older than 24 hours even when the break was earlier', async () => {
    await messageRepository.findResendCandidates(
      7,
      new Date('2026-12-01'),
      new Date('2026-12-11T12:00:00Z')
    );
    expect(prisma.messageMap.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ createdAt: { gte: new Date('2026-12-10T12:00:00Z') } }),
      })
    );
  });
});
