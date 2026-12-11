import { describe, expect, it, vi } from 'vitest';

const { deleteOlderThan } = vi.hoisted(() => ({ deleteOlderThan: vi.fn() }));
vi.mock('../../db/repositories/project-event.repository.js', () => ({
  projectEventRepository: { deleteOlderThan },
}));

import { cleanupProjectEvents } from '../project-events.worker.js';

describe('project events cleanup', () => {
  it('should remove only events last seen more than 30 days ago', async () => {
    deleteOlderThan.mockResolvedValue(2);
    const deleted = await cleanupProjectEvents(new Date('2026-12-11T12:00:00Z'));
    expect(deleteOlderThan).toHaveBeenCalledWith(new Date('2026-11-11T12:00:00Z'));
    expect(deleted).toBe(2);
  });
});
