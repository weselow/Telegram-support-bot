import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../db/__tests__/test-client.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { getProjectSettings, getSettingsForUser } from '../project-settings.service.js';
import { startSlaTimers } from '../sla.service.js';
import { startAutocloseTimer } from '../autoclose.service.js';
import { defaultSettings } from '../../config/settings.js';
import { resetTimingSettings, saveTimingSettings } from '../timing-settings.service.js';

// Бот проекта не запущен: вкладка «Сроки» обходится без Telegram
vi.mock('../../bot/bot-registry.js', () => ({
  getProjectBot: () => null,
  getSupportDesk: () => null,
}));

// Очередь — настоящая Redis; здесь важна только задержка, с которой её просят
vi.mock('../../jobs/queues.js', () => ({
  scheduleSlaJob: vi.fn().mockResolvedValue('job'),
  scheduleAutocloseJob: vi.fn().mockResolvedValue('job'),
  cancelSlaJob: vi.fn(),
  cancelAutocloseJob: vi.fn(),
}));

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

describe('project settings (real database)', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    vi.clearAllMocks();
  });

  async function createProject(name: string, own: Record<string, number | string> = {}) {
    const account = await accountRepository.create({ name: `Владелец ${name}` });
    const project = await projectRepository.create({ accountId: account.id, name });
    return testPrisma.project.update({ where: { id: project.id }, data: own });
  }

  async function createVisitor(projectId: number, topicId: number, tgUserId: bigint) {
    return testPrisma.user.create({
      data: { projectId, tgUserId, tgFirstName: 'Иван', topicId },
    });
  }

  it('should read the own terms of a project and the defaults of another without any', async () => {
    const own = await createProject('Свои сроки', {
      slaFirstReminderMinutes: 5,
      autocloseDays: 3,
      timezone: 'Europe/Moscow',
    });
    const plain = await createProject('По умолчанию');

    const ownSettings = await getProjectSettings(own.id);
    const plainSettings = await getProjectSettings(plain.id);

    expect(ownSettings.sla.firstReminderMinutes).toBe(5);
    expect(ownSettings.sla.secondReminderMinutes).toBe(defaultSettings.sla.secondReminderMinutes);
    expect(ownSettings.autoclose.days).toBe(3);
    expect(ownSettings.timezone).toBe('Europe/Moscow');
    expect(plainSettings).toEqual(defaultSettings);
  });

  it('should find the project of a visitor', async () => {
    const project = await createProject('Сайт', { autocloseDays: 14 });
    const visitor = await createVisitor(project.id, 100, 1001n);

    expect((await getSettingsForUser(visitor.id)).autoclose.days).toBe(14);
  });

  it('should set the reminders and the autoclose of each project by its own terms', async () => {
    const { scheduleSlaJob, scheduleAutocloseJob } = await import('../../jobs/queues.js');
    const first = await createProject('Первый', {
      slaFirstReminderMinutes: 5,
      slaSecondReminderMinutes: 15,
      slaEscalationMinutes: 60,
      autocloseDays: 3,
    });
    const second = await createProject('Второй', {
      slaFirstReminderMinutes: 20,
      slaSecondReminderMinutes: 45,
      slaEscalationMinutes: 240,
      autocloseDays: 14,
    });
    const plain = await createProject('Без своих значений');
    const visitors = [
      await createVisitor(first.id, 100, 1001n),
      await createVisitor(second.id, 200, 1002n),
      await createVisitor(plain.id, 300, 1003n),
    ];

    for (const [index, visitor] of visitors.entries()) {
      await startSlaTimers(visitor.id, 100 * (index + 1));
      await startAutocloseTimer(visitor.id, 100 * (index + 1));
    }

    const delays = (userId: string): number[] =>
      (scheduleSlaJob as unknown as { mock: { calls: [{ userId: string }, number][] } }).mock.calls
        .filter(([data]) => data.userId === userId)
        .map(([, delay]) => delay);
    const autocloseDelay = (userId: string): number | undefined =>
      (
        scheduleAutocloseJob as unknown as { mock: { calls: [{ userId: string }, number][] } }
      ).mock.calls.find(([data]) => data.userId === userId)?.[1];

    const [v1, v2, v3] = visitors;
    expect(delays(v1?.id ?? '')).toEqual([5 * MINUTE, 15 * MINUTE, 60 * MINUTE]);
    expect(autocloseDelay(v1?.id ?? '')).toBe(3 * DAY);
    expect(delays(v2?.id ?? '')).toEqual([20 * MINUTE, 45 * MINUTE, 240 * MINUTE]);
    expect(autocloseDelay(v2?.id ?? '')).toBe(14 * DAY);
    expect(delays(v3?.id ?? '')).toEqual([10 * MINUTE, 30 * MINUTE, 120 * MINUTE]);
    expect(autocloseDelay(v3?.id ?? '')).toBe(7 * DAY);
  });

  it('should set the reminders of a new ticket by the terms saved on the timing tab', async () => {
    const { scheduleSlaJob, scheduleAutocloseJob } = await import('../../jobs/queues.js');
    const account = await accountRepository.create({ name: 'Владелец', tgUserId: 555n });
    const project = await projectRepository.create({ accountId: account.id, name: 'Сайт' });

    const saved = await saveTimingSettings(project, account, {
      firstReminderMinutes: 3,
      secondReminderMinutes: 8,
      escalationMinutes: 45,
      autocloseDays: 2,
      timezone: 'Asia/Omsk',
      escalationTgUserId: '555',
    });
    const visitor = await createVisitor(project.id, 100, 1001n);
    await startSlaTimers(visitor.id, 100);
    await startAutocloseTimer(visitor.id, 100);

    expect(saved).not.toBe('unknown-senior');
    expect(vi.mocked(scheduleSlaJob).mock.calls.map(([, delay]) => delay)).toEqual([
      3 * MINUTE,
      8 * MINUTE,
      45 * MINUTE,
    ]);
    expect(vi.mocked(scheduleAutocloseJob).mock.calls[0]?.[1]).toBe(2 * DAY);
    expect((await getProjectSettings(project.id)).timezone).toBe('Asia/Omsk');
    const stored = await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(stored.escalationTgUserId).toBeNull();
  });

  it('should return a project to the defaults on reset', async () => {
    const account = await accountRepository.create({ name: 'Владелец', tgUserId: 556n });
    const own = await createProject('Свои сроки', { slaFirstReminderMinutes: 5, timezone: 'Europe/Moscow' });

    await resetTimingSettings(own, account);

    expect(await getProjectSettings(own.id)).toEqual(defaultSettings);
  });
});
