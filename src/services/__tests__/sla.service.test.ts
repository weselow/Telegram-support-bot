import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { startSlaTimers, cancelAllSlaTimers } from '../sla.service.js';

// Mock queues
vi.mock('../../jobs/queues.js', () => ({
  scheduleSlaJob: vi.fn(),
  cancelSlaJob: vi.fn(),
}));

vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// База: посетитель и его проект. Сборка настроек проекта и значения по умолчанию — настоящие
vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

const NO_OWN_VALUES = {
  timezone: null,
  slaFirstReminderMinutes: null,
  slaSecondReminderMinutes: null,
  slaEscalationMinutes: null,
  autocloseDays: null,
};

const MINUTE = 60 * 1000;

describe('sla.service', () => {
  let scheduleSlaJob: Mock;
  let cancelSlaJob: Mock;
  let findUser: Mock;
  let findProject: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    findUser = (await import('../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findUser.mockResolvedValue({ id: 'user-1', projectId: 1 });
    findProject.mockResolvedValue({ id: 1, ...NO_OWN_VALUES });

    const queues = await import('../../jobs/queues.js');
    scheduleSlaJob = queues.scheduleSlaJob as Mock;
    cancelSlaJob = queues.cancelSlaJob as Mock;
  });

  describe('startSlaTimers', () => {
    it('should schedule all three SLA jobs with the default terms', async () => {
      scheduleSlaJob.mockResolvedValue({});

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(true);
      expect(scheduleSlaJob).toHaveBeenCalledTimes(3);
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'first', minutes: 10 },
        600000
      );
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'second', minutes: 30 },
        1800000
      );
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'escalation', minutes: 120 },
        7200000
      );
    });

    it('should give each project its own terms', async () => {
      scheduleSlaJob.mockResolvedValue('job');
      const projects: Record<number, object> = {
        1: {
          id: 1,
          ...NO_OWN_VALUES,
          slaFirstReminderMinutes: 5,
          slaSecondReminderMinutes: 15,
          slaEscalationMinutes: 60,
        },
        2: {
          id: 2,
          ...NO_OWN_VALUES,
          slaFirstReminderMinutes: 20,
          slaSecondReminderMinutes: 45,
          slaEscalationMinutes: 240,
        },
      };
      findUser.mockImplementation((id: string) =>
        Promise.resolve({ id, projectId: id === 'user-1' ? 1 : 2 })
      );
      findProject.mockImplementation((id: number) => Promise.resolve(projects[id]));

      await startSlaTimers('user-1', 100);
      await startSlaTimers('user-2', 200);

      const call = (userId: string, level: string): unknown[] | undefined =>
        scheduleSlaJob.mock.calls.find(([data]) => {
          const job = data as { userId: string; level: string };
          return job.userId === userId && job.level === level;
        });
      const delays = (userId: string, level: string): unknown => call(userId, level)?.[1];
      const minutes = (userId: string, level: string): unknown =>
        (call(userId, level)?.[0] as { minutes?: number } | undefined)?.minutes;
      expect(delays('user-1', 'first')).toBe(5 * MINUTE);
      expect(delays('user-1', 'second')).toBe(15 * MINUTE);
      expect(delays('user-1', 'escalation')).toBe(60 * MINUTE);
      expect(delays('user-2', 'first')).toBe(20 * MINUTE);
      expect(delays('user-2', 'second')).toBe(45 * MINUTE);
      expect(delays('user-2', 'escalation')).toBe(240 * MINUTE);
      expect(minutes('user-1', 'first')).toBe(5);
      expect(minutes('user-1', 'second')).toBe(15);
      expect(minutes('user-1', 'escalation')).toBe(60);
      expect(minutes('user-2', 'first')).toBe(20);
      expect(minutes('user-2', 'second')).toBe(45);
      expect(minutes('user-2', 'escalation')).toBe(240);
    });

    it('should take the default term where a project has no own value for it', async () => {
      scheduleSlaJob.mockResolvedValue('job');
      findProject.mockResolvedValue({ id: 1, ...NO_OWN_VALUES, slaFirstReminderMinutes: 3 });

      await startSlaTimers('user-1', 100);

      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'first', minutes: 3 },
        3 * MINUTE
      );
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'second', minutes: 30 },
        1800000
      );
    });

    it('should schedule the default terms and report the error when the project cannot be read', async () => {
      scheduleSlaJob.mockResolvedValue('job');
      const failure = new Error('database is down');
      findProject.mockRejectedValue(failure);

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(true);
      expect(scheduleSlaJob).toHaveBeenCalledTimes(3);
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'first', minutes: 10 },
        10 * MINUTE
      );
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'second', minutes: 30 },
        30 * MINUTE
      );
      expect(scheduleSlaJob).toHaveBeenCalledWith(
        { userId: 'user-1', topicId: 100, level: 'escalation', minutes: 120 },
        120 * MINUTE
      );
      const { logger } = await import('../../utils/logger.js');
      const { captureError } = await import('../../config/sentry.js');
      expect(logger.error).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ action: 'startSlaTimers', userId: 'user-1' })
      );
    });

    it('should schedule the default terms when the user cannot be read', async () => {
      scheduleSlaJob.mockResolvedValue('job');
      findUser.mockRejectedValue(new Error('database is down'));

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(true);
      expect(scheduleSlaJob).toHaveBeenCalledTimes(3);
    });

    it('should schedule nothing and return false for an unknown user', async () => {
      findUser.mockResolvedValue(null);

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(false);
      expect(scheduleSlaJob).not.toHaveBeenCalled();
    });

    it('should return false on scheduling error', async () => {
      scheduleSlaJob.mockRejectedValue(new Error('Redis error'));

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(false);
    });

    it('should fail if any job scheduling fails', async () => {
      scheduleSlaJob
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('Redis error'))
        .mockResolvedValueOnce({});

      const result = await startSlaTimers('user-1', 100);

      expect(result).toBe(false);
    });
  });

  describe('cancelAllSlaTimers', () => {
    it('should cancel all three SLA jobs', async () => {
      cancelSlaJob.mockResolvedValue(undefined);

      await cancelAllSlaTimers('user-1', 100);

      expect(cancelSlaJob).toHaveBeenCalledTimes(3);
      expect(cancelSlaJob).toHaveBeenCalledWith('user-1', 100, 'first');
      expect(cancelSlaJob).toHaveBeenCalledWith('user-1', 100, 'second');
      expect(cancelSlaJob).toHaveBeenCalledWith('user-1', 100, 'escalation');
    });

    it('should not throw if some cancellations fail', async () => {
      cancelSlaJob
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Job not found'))
        .mockResolvedValueOnce(undefined);

      await expect(cancelAllSlaTimers('user-1', 100)).resolves.not.toThrow();
    });

    it('should handle all cancellations failing', async () => {
      cancelSlaJob.mockRejectedValue(new Error('Redis error'));

      await expect(cancelAllSlaTimers('user-1', 100)).resolves.not.toThrow();
    });
  });
});
