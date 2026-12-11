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
vi.mock('../../utils/logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../widget-presence.service.js', () => ({ getWidgetPresence: vi.fn() }));

import { prisma } from '../../db/client.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { getWidgetPresence } from '../widget-presence.service.js';
import { logger } from '../../utils/logger.js';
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

  it.each([
    ['7d', '2026-12-04T20:00:00Z', '2026-11-27T20:00:00Z'],
    ['30d', '2026-11-11T20:00:00Z', '2026-10-12T20:00:00Z'],
  ] as const)('should start the %s period at midnight of the project timezone', async (period, start, previousStart) => {
    await getSummary(project, period, now);
    const query = vi.mocked(prisma.$queryRaw).mock.calls[0]?.[0];
    expect(query).toHaveProperty('values');
    const values = (query as { values: unknown[] }).values;
    expect(values).toContainEqual(new Date(start));
    expect(values).toContainEqual(new Date(previousStart));
    expect(values).toContain(10);
    const dayQuery = vi.mocked(prisma.$queryRaw).mock.calls[1]?.[0] as { values: unknown[] };
    expect(dayQuery.values).toContain('Europe/Saratov');
  });

  it.each([
    ['7d', '2026-12-04T12:00:00Z'],
    ['30d', '2026-11-11T12:00:00Z'],
  ] as const)('should end the previous %s period a whole period before now', async (period, previousEnd) => {
    await getSummary(project, period, now);
    const query = vi.mocked(prisma.$queryRaw).mock.calls[0]?.[0] as { values: unknown[] };
    expect(query.values).toContainEqual(new Date(previousEnd));
  });

  it.each([null, '', 'неизвестно'])('should use the default for timezone %s', async (timezone) => {
    const result = await getSummary({ ...project, timezone }, '7d', now);
    expect(result.timezone).toBe(defaultSettings.timezone);
  });

  it('should answer with an empty widget mark and a warning when Redis fails', async () => {
    vi.mocked(getWidgetPresence).mockRejectedValue(new Error('Redis недоступен'));
    expect((await getSummary(project, '7d', now)).widget).toEqual({ lastSeenAt: null });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('should propagate a database error instead of showing empty metrics', async () => {
    vi.mocked(prisma.$queryRaw).mockReset().mockRejectedValue(new Error('База недоступна'));
    await expect(getSummary(project, '7d', now)).rejects.toThrow('База недоступна');
  });
});
