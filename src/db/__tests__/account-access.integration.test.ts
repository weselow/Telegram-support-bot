import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';

describe('account.repository: access decisions', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  describe('changeStatus', () => {
    it('should let only one of two simultaneous decisions change the status', async () => {
      const account = await accountRepository.create({ tgUserId: 9001n, status: 'PENDING' });

      const results = await Promise.all([
        accountRepository.changeStatus(account.id, 'PENDING', 'APPROVED'),
        accountRepository.changeStatus(account.id, 'PENDING', 'BLOCKED'),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
      const stored = await accountRepository.findById(account.id);
      expect(stored?.status).toBe(results[0] ? 'APPROVED' : 'BLOCKED');
    });

    it('should not change a status that is no longer the expected one', async () => {
      const account = await accountRepository.create({ tgUserId: 9002n, status: 'APPROVED' });

      expect(await accountRepository.changeStatus(account.id, 'PENDING', 'BLOCKED')).toBe(false);
      expect((await accountRepository.findById(account.id))?.status).toBe('APPROVED');
      expect(await accountRepository.changeStatus(999999, 'PENDING', 'APPROVED')).toBe(false);
    });
  });

  describe('updateProjectLimit', () => {
    it('should store an own limit, clear it back to the common one and keep the projects', async () => {
      const account = await accountRepository.create({ tgUserId: 9010n, status: 'APPROVED' });
      await projectRepository.create({ accountId: account.id, name: 'Первый' });
      await projectRepository.create({ accountId: account.id, name: 'Второй' });

      expect(await accountRepository.updateProjectLimit(account.id, 1)).toBe(true);
      expect((await accountRepository.findById(account.id))?.projectLimit).toBe(1);
      expect(await testPrisma.project.count({ where: { accountId: account.id } })).toBe(2);

      expect(await accountRepository.updateProjectLimit(account.id, null)).toBe(true);
      expect((await accountRepository.findById(account.id))?.projectLimit).toBeNull();
    });

    it('should report a missing account', async () => {
      expect(await accountRepository.updateProjectLimit(999999, 3)).toBe(false);
    });
  });

  describe('findWithAccess', () => {
    it('should count projects of approved and blocked accounts, invitations included', async () => {
      const owner = await accountRepository.create({ tgUserId: 9003n, status: 'APPROVED' });
      const blocked = await accountRepository.create({ tgUserId: 9004n, status: 'BLOCKED' });
      const invited = await accountRepository.create({
        tgUsername: 'invited_one',
        status: 'APPROVED',
      });
      await accountRepository.create({ tgUserId: 9005n, status: 'PENDING' });
      await projectRepository.create({ accountId: owner.id, name: 'Первый' });
      await projectRepository.create({ accountId: owner.id, name: 'Второй' });
      await projectRepository.create({ accountId: blocked.id, name: 'Закрытый' });

      const accounts = await accountRepository.findWithAccess();

      const counts = new Map(accounts.map((item) => [item.id, item._count.projects]));
      expect(counts.get(owner.id)).toBe(2);
      expect(counts.get(blocked.id)).toBe(1);
      expect(counts.get(invited.id)).toBe(0);
      expect(accounts.every((item) => item.status !== 'PENDING')).toBe(true);
    });
  });

  describe('findApplications', () => {
    it('should list only submitted applications, newest first', async () => {
      const older = await accountRepository.create({
        tgUserId: 9006n,
        requestSite: 'older.example',
      });
      await accountRepository.create({ tgUserId: 9007n });
      const newer = await accountRepository.create({
        tgUserId: 9008n,
        requestSite: 'newer.example',
      });
      await testPrisma.account.update({
        where: { id: older.id },
        data: { createdAt: new Date('2026-01-01T00:00:00Z') },
      });

      const applications = await accountRepository.findApplications();

      expect(applications.map((item) => item.id)).toEqual([newer.id, older.id]);
    });
  });

  describe('saveApplication', () => {
    it('should tell the first application from a repeated one', async () => {
      const account = await accountRepository.create({ tgUserId: 9009n });

      expect(await accountRepository.saveApplication(account.id, 'first.example', null)).toBe(
        'first'
      );
      expect(await accountRepository.saveApplication(account.id, 'second.example', 'О нас')).toBe(
        'again'
      );
      expect(await accountRepository.findById(account.id)).toMatchObject({
        requestSite: 'second.example',
        requestNote: 'О нас',
      });
    });

    it('should not write an application for an account that is not pending', async () => {
      const account = await accountRepository.create({ tgUserId: 9010n, status: 'APPROVED' });

      expect(await accountRepository.saveApplication(account.id, 'site.example', null)).toBeNull();
      expect((await accountRepository.findById(account.id))?.requestSite).toBeNull();
    });
  });

  describe('findLatestSignedInByTgUsername', () => {
    it('should take the most recently updated signed-in account and skip invitations', async () => {
      await accountRepository.create({ tgUsername: 'shared_name', status: 'APPROVED' });
      const earlier = await accountRepository.create({
        tgUserId: 9011n,
        tgUsername: 'shared_name',
      });
      const later = await accountRepository.create({ tgUserId: 9012n, tgUsername: 'shared_name' });
      await testPrisma.account.update({
        where: { id: earlier.id },
        data: { updatedAt: new Date(Date.now() + 60_000) },
      });

      const found = await accountRepository.findLatestSignedInByTgUsername('@Shared_Name');

      expect(found?.id).toBe(earlier.id);
      expect(found?.id).not.toBe(later.id);
      expect(await accountRepository.findLatestSignedInByTgUsername('nobody_here')).toBeNull();
    });
  });

  describe('recordLogin', () => {
    it('should store the current @name in normal form and the name, and mark the login', async () => {
      const account = await accountRepository.create({
        tgUserId: 9013n,
        tgUsername: 'old_name',
        name: 'Старое имя',
      });

      const updated = await accountRepository.recordLogin(account.id, {
        tgUsername: '@New_Name',
        name: 'Новое имя',
      });

      expect(updated).toMatchObject({ tgUsername: 'new_name', name: 'Новое имя' });
      expect(updated.lastLoginAt).not.toBeNull();
      expect(await accountRepository.findLatestSignedInByTgUsername('old_name')).toBeNull();
    });
  });

  describe('updateProfile', () => {
    it('should clear the @name without marking a login', async () => {
      const account = await accountRepository.create({ tgUserId: 9014n, tgUsername: 'some_name' });

      const updated = await accountRepository.updateProfile(account.id, {
        tgUsername: null,
        name: null,
      });

      expect(updated).toMatchObject({ tgUsername: null, name: null, lastLoginAt: null });
    });
  });
});
