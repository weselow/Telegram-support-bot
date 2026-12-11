import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { defaultSettings } from '../../config/settings.js';
import {
  getEscalationRecipient,
  getProjectSettings,
  getSettingsForUser,
} from '../project-settings.service.js';

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

const NO_OWN_VALUES = {
  timezone: null,
  slaFirstReminderMinutes: null,
  slaSecondReminderMinutes: null,
  slaEscalationMinutes: null,
  autocloseDays: null,
};

describe('project-settings.service', () => {
  let findProject: Mock;
  let findUser: Mock;
  let warn: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findUser = (await import('../../db/repositories/user.repository.js')).userRepository
      .findById as Mock;
    warn = (await import('../../utils/logger.js')).logger.warn as Mock;
  });

  describe('getProjectSettings', () => {
    it('should return the defaults for a project with no own values', async () => {
      findProject.mockResolvedValue({ id: 1, ...NO_OWN_VALUES });

      expect(await getProjectSettings(1)).toEqual(defaultSettings);
      expect(findProject).toHaveBeenCalledWith(1);
    });

    it('should return the own values of the project over the defaults', async () => {
      findProject.mockResolvedValue({
        id: 2,
        ...NO_OWN_VALUES,
        timezone: 'Europe/Moscow',
        autocloseDays: 14,
      });

      const settings = await getProjectSettings(2);

      expect(settings.timezone).toBe('Europe/Moscow');
      expect(settings.autoclose.days).toBe(14);
      expect(settings.sla).toEqual(defaultSettings.sla);
    });

    it('should return the defaults and warn when the project does not exist', async () => {
      findProject.mockResolvedValue(null);

      expect(await getProjectSettings(99)).toEqual(defaultSettings);
      expect(warn).toHaveBeenCalledWith({ projectId: 99 }, expect.any(String));
    });

    it('should use the default time zone and warn when the project holds an unknown one', async () => {
      findProject.mockResolvedValue({ id: 3, ...NO_OWN_VALUES, timezone: 'Mars/Olympus' });

      const settings = await getProjectSettings(3);

      expect(settings.timezone).toBe(defaultSettings.timezone);
      expect(warn).toHaveBeenCalledWith(
        { projectId: 3, timezone: 'Mars/Olympus' },
        expect.any(String)
      );
    });

    it('should let a database error through to the caller', async () => {
      findProject.mockRejectedValue(new Error('database is down'));

      await expect(getProjectSettings(1)).rejects.toThrow('database is down');
    });
  });

  describe('getSettingsForUser', () => {
    it('should read the project of the user', async () => {
      findUser.mockResolvedValue({ id: 'user-1', projectId: 2 });
      findProject.mockResolvedValue({ id: 2, ...NO_OWN_VALUES, autocloseDays: 14 });

      const settings = await getSettingsForUser('user-1');

      expect(findProject).toHaveBeenCalledWith(2);
      expect(settings.autoclose.days).toBe(14);
    });

    it('should fail for an unknown user', async () => {
      findUser.mockResolvedValue(null);

      await expect(getSettingsForUser('user-1')).rejects.toThrow('not found');
    });
  });

  describe('getEscalationRecipient', () => {
    it('should take the senior chosen in the project', async () => {
      findProject.mockResolvedValue({ id: 1, accountId: 4, escalationTgUserId: 600n });

      expect(await getEscalationRecipient(1)).toBe(600n);
    });

    it('should take the account owner when no senior is chosen', async () => {
      const { accountRepository } = await import('../../db/repositories/account.repository.js');
      findProject.mockResolvedValue({ id: 1, accountId: 4, escalationTgUserId: null });
      vi.mocked(accountRepository.findById).mockResolvedValue({ id: 4, tgUserId: 555n } as never);

      expect(await getEscalationRecipient(1)).toBe(555n);
      expect(accountRepository.findById).toHaveBeenCalledWith(4);
    });

    it('should know nobody when the owner has no Telegram number yet', async () => {
      const { accountRepository } = await import('../../db/repositories/account.repository.js');
      findProject.mockResolvedValue({ id: 1, accountId: 4, escalationTgUserId: null });
      vi.mocked(accountRepository.findById).mockResolvedValue({ id: 4, tgUserId: null } as never);

      expect(await getEscalationRecipient(1)).toBeNull();
    });

    it('should know nobody for a missing project', async () => {
      findProject.mockResolvedValue(null);

      expect(await getEscalationRecipient(1)).toBeNull();
    });
  });
});
