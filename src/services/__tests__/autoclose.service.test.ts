import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { startAutocloseTimer } from '../autoclose.service.js';

vi.mock('../../jobs/queues.js', () => ({
  scheduleAutocloseJob: vi.fn(),
  cancelAutocloseJob: vi.fn(),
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

const DAY = 24 * 60 * 60 * 1000;

describe('autoclose.service', () => {
  let scheduleAutocloseJob: Mock;
  let findUser: Mock;
  let findProject: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    scheduleAutocloseJob = (await import('../../jobs/queues.js')).scheduleAutocloseJob as Mock;
    scheduleAutocloseJob.mockResolvedValue('job');
    findUser = (await import('../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    findUser.mockImplementation((id: string) =>
      Promise.resolve({ id, projectId: id === 'user-1' ? 1 : id === 'user-2' ? 2 : 3 })
    );
    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockImplementation((id: number) =>
      Promise.resolve({
        id,
        ...NO_OWN_VALUES,
        autocloseDays: id === 1 ? 3 : id === 2 ? 14 : null,
      })
    );
  });

  describe('startAutocloseTimer', () => {
    it('should give each project its own autoclose term', async () => {
      await startAutocloseTimer('user-1', 100);
      await startAutocloseTimer('user-2', 200);

      expect(scheduleAutocloseJob).toHaveBeenCalledWith({ userId: 'user-1', topicId: 100, days: 3 }, 3 * DAY);
      expect(scheduleAutocloseJob).toHaveBeenCalledWith(
        { userId: 'user-2', topicId: 200, days: 14 },
        14 * DAY
      );
    });

    it('should use the default term for a project without its own value', async () => {
      await startAutocloseTimer('user-3', 300);

      expect(scheduleAutocloseJob).toHaveBeenCalledWith({ userId: 'user-3', topicId: 300, days: 7 }, 7 * DAY);
    });

    it('should return true when the timer is scheduled', async () => {
      expect(await startAutocloseTimer('user-1', 100)).toBe(true);
    });

    it('should schedule the default term and report the error when the project cannot be read', async () => {
      const failure = new Error('database is down');
      findProject.mockRejectedValue(failure);

      expect(await startAutocloseTimer('user-1', 100)).toBe(true);

      expect(scheduleAutocloseJob).toHaveBeenCalledWith({ userId: 'user-1', topicId: 100, days: 7 }, 7 * DAY);
      const { logger } = await import('../../utils/logger.js');
      const { captureError } = await import('../../config/sentry.js');
      expect(logger.error).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ action: 'startAutocloseTimer', userId: 'user-1' })
      );
    });

    it('should return false and schedule nothing for an unknown user', async () => {
      findUser.mockResolvedValue(null);

      expect(await startAutocloseTimer('user-1', 100)).toBe(false);
      expect(scheduleAutocloseJob).not.toHaveBeenCalled();
    });

    it('should return false on scheduling error', async () => {
      scheduleAutocloseJob.mockRejectedValue(new Error('Redis error'));

      expect(await startAutocloseTimer('user-1', 100)).toBe(false);
    });
  });
});
