import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanDatabase, connectTestDatabase, disconnectTestDatabase, testPrisma } from './test-client.js';
import { getSummary } from '../../services/summary.service.js';
import type { Project } from '../../generated/prisma/client.js';

vi.mock('../../services/widget-presence.service.js', () => ({ getWidgetPresence: vi.fn().mockResolvedValue(null) }));

const now = new Date('2026-12-11T12:00:00Z');
const DAY = 86_400_000;

describe('summary integration', () => {
  let project: Project;
  let otherProject: Project;
  beforeAll(connectTestDatabase);
  afterAll(async () => { await cleanDatabase(); await disconnectTestDatabase(); });
  beforeEach(async () => {
    await cleanDatabase();
    const account = await testPrisma.account.create({ data: { name: 'Владелец' } });
    project = await testPrisma.project.create({ data: { accountId: account.id, name: 'Сайт', publicKey: 'pk_' + 'a'.repeat(32), timezone: 'Europe/Saratov' } });
    otherProject = await testPrisma.project.create({ data: { accountId: account.id, name: 'Другой', publicKey: 'pk_' + 'b'.repeat(32) } });
  });

  it('should return zeros and nulls for a project without tickets', async () => {
    const result = await getSummary(project, '7d', now);
    expect(result).toMatchObject({ tickets: 0, newLeads: 0, openNow: 0, undelivered: 0, avgFirstReplySeconds: null, answeredBeforeReminderShare: null, previous: { tickets: 0, newLeads: 0 } });
    expect(result.days.every((day) => day.tickets === 0)).toBe(true);
    expect(result.days).toHaveLength(7);
    expect(result.days.at(-1)?.date).toBe('2026-12-11');
  });

  // Europe/Saratov = UTC+4: период начинается с полуночи по поясу проекта.
  // Прошлый период той же длины, что текущий: кончается за days суток до now, а не на границе текущего.
  it.each([
    [7, '2026-12-04T20:00:00Z', '2026-12-05'],
    [30, '2026-11-11T20:00:00Z', '2026-11-12'],
  ] as const)('should count tickets and new leads on the %i day borders', async (days, start, firstDate) => {
    const from = new Date(start).getTime();
    const previousUntil = now.getTime() - days * DAY;
    for (const [index, createdAt] of [from - days * DAY - 1, from - days * DAY, previousUntil - 1, previousUntil, from, now.getTime() - 1, now.getTime()].entries()) {
      await testPrisma.user.create({ data: { projectId: project.id, createdAt: new Date(createdAt), tgUserId: BigInt(index + 1) } });
    }
    await testPrisma.user.create({ data: { projectId: otherProject.id, createdAt: new Date(from), phone: 'контакт' } });
    // Старое обращение стало лидом только в текущем периоде.
    await testPrisma.user.create({ data: { projectId: project.id, createdAt: new Date(from - 3 * days * DAY), phone: 'контакт', contactReceivedAt: new Date(from) } });
    const result = await getSummary(project, days === 7 ? '7d' : '30d', now);
    expect(result).toMatchObject({ tickets: 2, newLeads: 3, previous: { tickets: 2, newLeads: 2 } });
    expect(result.days.reduce((sum, day) => sum + day.tickets, 0)).toBe(2);
    expect(result.days).toHaveLength(days);
    expect(result.days[0]?.date).toBe(firstDate);
  });

  it('should bucket days in the project timezone', async () => {
    for (const createdAt of ['2026-12-09T19:59:59Z', '2026-12-09T20:00:00Z']) {
      await testPrisma.user.create({ data: { projectId: project.id, createdAt: new Date(createdAt) } });
    }
    const result = await getSummary(project, '7d', now);
    expect(result.days).toContainEqual({ date: '2026-12-09', tickets: 1 });
    expect(result.days).toContainEqual({ date: '2026-12-10', tickets: 1 });
  });

  it('should exclude tickets without a reply from the average first reply time and not count internal notes as a reply', async () => {
    const createdAt = new Date('2026-12-10T10:00:00Z');
    const user = await testPrisma.user.create({ data: { projectId: project.id, createdAt } });
    await testPrisma.user.create({ data: { projectId: project.id, createdAt } });
    await testPrisma.messageMap.createMany({ data: [
      { userId: user.id, direction: 'SUPPORT_TO_USER', createdAt: new Date('2026-12-10T09:59:00Z') },
      { userId: user.id, direction: 'USER_TO_SUPPORT', createdAt },
      { userId: user.id, direction: 'SUPPORT_TO_USER', isInternal: true, createdAt: new Date('2026-12-10T10:01:00Z') },
      { userId: user.id, direction: 'SUPPORT_TO_USER', createdAt: new Date('2026-12-10T10:02:00Z') },
      { userId: user.id, direction: 'SUPPORT_TO_USER', createdAt: new Date('2026-12-10T10:05:00Z') },
    ] });
    const result = await getSummary(project, '7d', now);
    expect(result.avgFirstReplySeconds).toBe(120);
    expect(result.answeredBeforeReminderShare).toBe(1);
  });

  it('should count a ticket answered after a reminder as not answered before reminder', async () => {
    const createdAt = new Date('2026-12-10T10:00:00Z');
    for (const offset of [-1, 1]) {
      const user = await testPrisma.user.create({ data: { projectId: project.id, createdAt } });
      await testPrisma.messageMap.createMany({ data: [
        { userId: user.id, direction: 'USER_TO_SUPPORT', createdAt },
        { userId: user.id, direction: 'SUPPORT_TO_USER', createdAt: new Date(createdAt.getTime() + 120_000) },
      ] });
      await testPrisma.ticketEvent.create({ data: { userId: user.id, eventType: 'SLA_REMINDER', newValue: 'first', createdAt: new Date(createdAt.getTime() + 120_000 + offset) } });
    }
    expect((await getSummary(project, '7d', now)).answeredBeforeReminderShare).toBe(0.5);
  });

  it('should count only FAILED messages as undelivered and count open tickets across all periods', async () => {
    const user = await testPrisma.user.create({ data: { projectId: project.id, createdAt: new Date('2020-01-01'), status: 'WAITING_CLIENT' } });
    await testPrisma.user.create({ data: { projectId: project.id, status: 'CLOSED' } });
    const foreign = await testPrisma.user.create({ data: { projectId: otherProject.id } });
    await testPrisma.messageMap.createMany({ data: [
      { userId: user.id, direction: 'USER_TO_SUPPORT', deliveryStatus: 'FAILED' },
      { userId: user.id, direction: 'USER_TO_SUPPORT', deliveryStatus: 'PENDING' },
      { userId: user.id, direction: 'SUPPORT_TO_USER', deliveryStatus: 'DELIVERED' },
      { userId: user.id, direction: 'USER_TO_SUPPORT' },
      { userId: foreign.id, direction: 'USER_TO_SUPPORT', deliveryStatus: 'FAILED' },
    ] });
    expect(await getSummary(project, '7d', now)).toMatchObject({ undelivered: 1, openNow: 1 });
  });
});
