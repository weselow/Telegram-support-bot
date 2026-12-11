import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  testPrisma,
} from './test-client.js';

describe('project.repository', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  describe('updateSite', () => {
    it('should save the name and domains without changing omitted wizard steps', async () => {
      const account = await accountRepository.create({ name: 'Владелец' });
      const wizardSteps = { site: '2026-12-01T00:00:00.000Z', bot: '2026-12-02T00:00:00.000Z' };
      const project = await projectRepository.create({
        accountId: account.id,
        name: 'Старое имя',
        domains: ['old.example'],
        wizardSteps,
      });

      const updated = await projectRepository.updateSite(project.id, {
        name: 'Новое имя',
        domains: ['site.example'],
      });

      expect(updated).toMatchObject({ id: project.id, name: 'Новое имя', wizardSteps });
      const saved = await testPrisma.project.findUniqueOrThrow({
        where: { id: project.id },
        include: { domains: true },
      });
      expect(saved).toMatchObject({ name: 'Новое имя', wizardSteps });
      expect(saved.domains.map(({ domain }) => domain)).toEqual(['site.example']);
    });

    it('should replace wizard steps when they are provided', async () => {
      const account = await accountRepository.create({ name: 'Владелец' });
      const project = await projectRepository.create({
        accountId: account.id,
        name: 'Сайт',
        domains: ['site.example'],
        wizardSteps: { site: '2026-12-01T00:00:00.000Z', bot: '2026-12-02T00:00:00.000Z' },
      });
      const wizardSteps = { site: '2026-12-11T00:00:00.000Z', group: '2026-12-11T01:00:00.000Z' };

      const updated = await projectRepository.updateSite(project.id, {
        name: 'Сайт',
        domains: ['site.example'],
        wizardSteps,
      });

      expect(updated.wizardSteps).toEqual(wizardSteps);
      const saved = await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } });
      expect(saved.wizardSteps).toEqual(wizardSteps);
    });

    it('should replace domains with exactly the supplied domains and positions', async () => {
      const account = await accountRepository.create({ name: 'Владелец' });
      const project = await projectRepository.create({
        accountId: account.id,
        name: 'Сайт',
        domains: ['remove.example', 'alpha.example', 'zeta.example'],
      });

      await projectRepository.updateSite(project.id, {
        name: 'Сайт',
        domains: ['zeta.example', 'new.example', 'alpha.example'],
      });

      const domains = await testPrisma.projectDomain.findMany({
        where: { projectId: project.id },
        select: { domain: true, position: true },
        orderBy: { position: 'asc' },
      });
      expect(domains).toEqual([
        { domain: 'zeta.example', position: 0 },
        { domain: 'new.example', position: 1 },
        { domain: 'alpha.example', position: 2 },
      ]);
    });
  });
});
