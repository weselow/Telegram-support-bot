import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../generated/prisma/client.js';
import { defaultSettings } from '../../config/settings.js';

vi.mock('../../db/client.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    telegramConnection: { findUnique: vi.fn() },
    projectEvent: { findMany: vi.fn() },
  },
}));
vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { countOpenByProject: vi.fn() },
}));
vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: { countFailedInProject: vi.fn() },
}));
vi.mock('../widget-presence.service.js', () => ({ getWidgetPresence: vi.fn() }));

import { prisma } from '../../db/client.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { getWidgetPresence } from '../widget-presence.service.js';
import { getSummary } from '../summary.service.js';

const project = { id: 10, timezone: 'Europe/Saratov' } as Project;
const now = new Date('2026-12-11T12:00:00Z');
const zeros = {
  tickets: 0, newLeads: 0, previousTickets: 0, previousNewLeads: 0,
  avgFirstReplySeconds: null, answeredBeforeReminderShare: null,
};

describe('summary.service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([zeros]).mockResolvedValueOnce([]);
    vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.projectEvent.findMany).mockResolvedValue([]);
    vi.mocked(userRepository.countOpenByProject).mockResolvedValue(new Map());
    vi.mocked(messageRepository.countFailedInProject).mockResolvedValue(0);
    vi.mocked(getWidgetPresence).mockResolvedValue(null);
  });

  it('should return zeros and nulls for a project without tickets', async () => {
    expect(await getSummary(project, '7d', now)).toEqual({
      period: '7d', timezone: 'Europe/Saratov', tickets: 0, newLeads: 0, openNow: 0,
      avgFirstReplySeconds: null, answeredBeforeReminderShare: null, undelivered: 0,
      previous: { tickets: 0, newLeads: 0 }, days: [], connection: null,
      widget: { lastSeenAt: null }, lastEvents: [],
    });
    expect(userRepository.countOpenByProject).toHaveBeenCalledWith([10]);
    expect(messageRepository.countFailedInProject).toHaveBeenCalledWith(10);
    expect(prisma.projectEvent.findMany).toHaveBeenCalledWith({
      where: { projectId: 10 }, orderBy: [{ lastOccurredAt: 'desc' }, { id: 'asc' }], take: 5,
    });
  });

  it('should return the open count of the requested project from the map', async () => {
    vi.mocked(userRepository.countOpenByProject).mockResolvedValue(new Map([[10, 3], [20, 8]]));

    expect((await getSummary(project, '7d', now)).openNow).toBe(3);
  });

  it.each(['7d', '30d'] as const)('should parameterize the %s period and timezone', async (period) => {
    await getSummary(project, period, now);
    const query = vi.mocked(prisma.$queryRaw).mock.calls[0]?.[0];
    expect(query).toHaveProperty('values');
    const values = (query as { values: unknown[] }).values;
    const days = period === '7d' ? 7 : 30;
    expect(values).toContainEqual(new Date(now.getTime() - days * 86_400_000));
    expect(values).toContainEqual(new Date(now.getTime() - days * 2 * 86_400_000));
    expect(values).toContain(10);
    const dayQuery = vi.mocked(prisma.$queryRaw).mock.calls[1]?.[0] as { values: unknown[] };
    expect(dayQuery.values).toContain('Europe/Saratov');
  });

  it.each([null, '', 'неизвестно'])('should use the default for timezone %s', async (timezone) => {
    const result = await getSummary({ ...project, timezone }, '7d', now);
    expect(result.timezone).toBe(defaultSettings.timezone);
  });

  it('should propagate a database error instead of showing empty metrics', async () => {
    vi.mocked(prisma.$queryRaw).mockReset().mockRejectedValue(new Error('База недоступна'));
    await expect(getSummary(project, '7d', now)).rejects.toThrow('База недоступна');
  });
});
