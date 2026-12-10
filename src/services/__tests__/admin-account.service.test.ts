import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Account } from '../../generated/prisma/client.js';

vi.mock('../../config/env.js', () => ({
  env: { SERVICE_OWNER_TG_IDS: [111n, 222n] },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../db/repositories/account.repository.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../db/repositories/account.repository.js')>();
  return {
    normalizeTgUsername: original.normalizeTgUsername,
    accountRepository: {
      findByTgUserId: vi.fn(),
      findInvitationByTgUsername: vi.fn(),
      create: vi.fn(),
      updateTgUserId: vi.fn(),
      updateStatus: vi.fn(),
      recordLogin: vi.fn(),
      updateProfile: vi.fn(),
    },
  };
});

import { adminRole, isServiceOwner, resolveLoginAccount } from '../admin-account.service.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { logger } from '../../utils/logger.js';

function account(overrides: Partial<Account>): Account {
  return {
    id: 1,
    tgUserId: 555n,
    tgUsername: 'owner_name',
    name: 'Иван',
    status: 'APPROVED',
    requestSite: null,
    requestNote: null,
    lastLoginAt: null,
    projectLimit: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

const LOGGED_IN_AT = new Date('2026-12-10T10:00:00Z');

describe('admin-account.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(null);
    vi.mocked(accountRepository.findInvitationByTgUsername).mockResolvedValue(null);
    vi.mocked(accountRepository.recordLogin).mockImplementation((id) =>
      Promise.resolve(account({ id, lastLoginAt: LOGGED_IN_AT }))
    );
  });

  describe('isServiceOwner', () => {
    it('should recognise numbers from SERVICE_OWNER_TG_IDS only', () => {
      expect(isServiceOwner(222n)).toBe(true);
      expect(isServiceOwner(555n)).toBe(false);
      expect(isServiceOwner(null)).toBe(false);
    });
  });

  describe('adminRole', () => {
    it('should give the service owner role by Telegram number', () => {
      expect(adminRole(account({ tgUserId: 111n }))).toBe('service_owner');
      expect(adminRole(account({ tgUserId: 555n }))).toBe('owner');
    });
  });

  describe('resolveLoginAccount', () => {
    it('should find the account by Telegram number and record the login', async () => {
      vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(account({ id: 4 }));

      const result = await resolveLoginAccount({ id: 555, username: 'someone', firstName: 'Иван' });

      expect(accountRepository.findByTgUserId).toHaveBeenCalledWith(555n);
      expect(accountRepository.findInvitationByTgUsername).not.toHaveBeenCalled();
      expect(accountRepository.recordLogin).toHaveBeenCalledWith(4, {
        tgUsername: 'someone',
        name: 'Иван',
      });
      expect(result.lastLoginAt).toEqual(LOGGED_IN_AT);
    });

    it('should rewrite a changed @name and name from Telegram on every login', async () => {
      vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(
        account({ id: 4, tgUsername: 'old_name', name: 'Старое имя' })
      );

      await resolveLoginAccount({ id: 555, username: 'New_Name', firstName: 'Иван', lastName: 'Петров' });

      expect(accountRepository.recordLogin).toHaveBeenCalledWith(4, {
        tgUsername: 'New_Name',
        name: 'Иван Петров',
      });
    });

    it('should drop the recorded @name when the person no longer has one', async () => {
      vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(account({ id: 4 }));

      await resolveLoginAccount({ id: 555, firstName: 'Иван' });

      expect(accountRepository.recordLogin).toHaveBeenCalledWith(4, {
        tgUsername: null,
        name: 'Иван',
      });
    });

    it('should claim the invited account found by @name in lower case', async () => {
      vi.mocked(accountRepository.findInvitationByTgUsername).mockResolvedValue(
        account({ id: 9, tgUserId: null, tgUsername: 'invited_one' })
      );
      vi.mocked(accountRepository.updateTgUserId).mockResolvedValue(
        account({ id: 9, tgUserId: 555n, tgUsername: 'invited_one' })
      );

      await resolveLoginAccount({ id: 555, username: 'Invited_One', firstName: 'Пётр' });

      expect(accountRepository.findInvitationByTgUsername).toHaveBeenCalledWith('invited_one');
      expect(accountRepository.updateTgUserId).toHaveBeenCalledWith(9, 555n);
      expect(accountRepository.create).not.toHaveBeenCalled();
      expect(accountRepository.recordLogin).toHaveBeenCalledWith(9, {
        tgUsername: 'Invited_One',
        name: 'Пётр',
      });
    });

    it('should file an application when no invitation carries the @name', async () => {
      vi.mocked(accountRepository.create).mockResolvedValue(account({ id: 10, status: 'PENDING' }));

      await resolveLoginAccount({ id: 555, username: 'renamed', firstName: 'Пётр' });

      expect(accountRepository.findInvitationByTgUsername).toHaveBeenCalledWith('renamed');
      expect(accountRepository.updateTgUserId).not.toHaveBeenCalled();
      expect(accountRepository.create).toHaveBeenCalled();
    });

    it('should create a pending application for a stranger', async () => {
      vi.mocked(accountRepository.create).mockResolvedValue(account({ id: 12, status: 'PENDING' }));

      await resolveLoginAccount({
        id: 555,
        username: 'stranger',
        firstName: 'Анна',
        lastName: 'Петрова',
      });

      expect(accountRepository.create).toHaveBeenCalledWith({
        tgUserId: 555n,
        tgUsername: 'stranger',
        name: 'Анна Петрова',
        status: 'PENDING',
      });
      expect(accountRepository.recordLogin).toHaveBeenCalledWith(12, expect.anything());
    });

    it('should not search by @name when the user has none', async () => {
      vi.mocked(accountRepository.create).mockResolvedValue(account({ id: 12, status: 'PENDING' }));

      await resolveLoginAccount({ id: 555, firstName: 'Анна' });

      expect(accountRepository.findInvitationByTgUsername).not.toHaveBeenCalled();
      expect(accountRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ tgUsername: null, name: 'Анна' })
      );
    });

    it('should create the service owner account approved', async () => {
      vi.mocked(accountRepository.create).mockResolvedValue(account({ id: 1, tgUserId: 111n }));

      await resolveLoginAccount({ id: 111, username: 'boss', firstName: 'Виктор' });

      expect(accountRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ tgUserId: 111n, status: 'APPROVED' })
      );
    });

    it.each(['PENDING', 'BLOCKED'] as const)(
      'should approve the service owner whose account was %s and warn',
      async (status) => {
        vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(
          account({ id: 7, tgUserId: 111n, status })
        );
        vi.mocked(accountRepository.updateStatus).mockResolvedValue(
          account({ id: 7, tgUserId: 111n, status: 'APPROVED' })
        );

        await resolveLoginAccount({ id: 111, firstName: 'Виктор' });

        expect(accountRepository.updateStatus).toHaveBeenCalledWith(7, 'APPROVED');
        expect(logger.warn).toHaveBeenCalledWith(
          { accountId: 7, previousStatus: status },
          'Service owner account approved on login'
        );
        expect(accountRepository.recordLogin).toHaveBeenCalledWith(7, expect.anything());
      }
    );

    it('should leave an approved service owner as is', async () => {
      vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(
        account({ id: 7, tgUserId: 111n })
      );

      await resolveLoginAccount({ id: 111, firstName: 'Виктор' });

      expect(accountRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('should return a blocked account without recording a login', async () => {
      vi.mocked(accountRepository.findByTgUserId).mockResolvedValue(
        account({ id: 4, status: 'BLOCKED' })
      );
      vi.mocked(accountRepository.updateProfile).mockResolvedValue(
        account({ id: 4, status: 'BLOCKED', tgUsername: 'renamed' })
      );

      const result = await resolveLoginAccount({ id: 555, username: 'renamed', firstName: 'Иван' });

      expect(result.status).toBe('BLOCKED');
      expect(accountRepository.recordLogin).not.toHaveBeenCalled();
      expect(accountRepository.updateProfile).toHaveBeenCalledWith(4, {
        tgUsername: 'renamed',
        name: 'Иван',
      });
    });
  });
});
