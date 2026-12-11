import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Project } from '../../generated/prisma/client.js';

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { updateSite: vi.fn() },
}));
vi.mock('../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findByProjectId: vi.fn() },
}));

import {
  getWizardView,
  markStepDone,
  parseSiteDomains,
  readWizardMarks,
  saveWizardSite,
  toSiteDomain,
  unmarkStep,
} from '../wizard.service.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../db/repositories/project-domain.repository.js';
import { logger } from '../../utils/logger.js';

const CYRILLIC = 'xn----1-eddldb4czbcgk3p.xn--p1ai';

function project(overrides: Partial<Project>): Project {
  return {
    id: 10,
    accountId: 4,
    name: 'Мебель Дом',
    publicKey: 'pk_00000000000000000000000000000000',
    timezone: null,
    allowAnyOrigin: false,
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    escalationTgUserId: null,
    widgetSettings: null,
    texts: null,
    wizardSteps: null,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    ...overrides,
  };
}

function domainRow(domain: string) {
  return {
    id: domain,
    projectId: 10,
    domain,
    position: 0,
    createdAt: new Date('2026-12-02T00:00:00Z'),
  };
}

describe('wizard.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('toSiteDomain', () => {
    it.each([
      ['a bare domain', 'mebel-dom.example', 'mebel-dom.example'],
      ['www', 'www.mebel-dom.example', 'www.mebel-dom.example'],
      ['a copied address', 'https://Mebel-Dom.example/catalog?x=1', 'mebel-dom.example'],
      ['a port', 'mebel-dom.example:8080', 'mebel-dom.example'],
      ['a query without a path', 'https://mebel-dom.example?utm=1#top', 'mebel-dom.example'],
      ['a cyrillic domain', 'сервер-для-1с.рф', CYRILLIC],
      ['a cyrillic domain with a scheme', 'https://Сервер-для-1с.рф/', CYRILLIC],
      ['punycode', CYRILLIC, CYRILLIC],
    ])('should take %s', (_name, entry, expected) => {
      expect(toSiteDomain(entry)).toBe(expected);
    });

    it.each([
      ['words with spaces', 'мебель дом сайт'],
      ['no dot', 'localhost'],
      ['empty', '   '],
      ['an IP address', '192.168.0.1'],
      ['the any-site entry', '*'],
      ['an underscore', 'my_site.example'],
      ['a hyphen at the edge', '-site.example'],
      ['an empty label', 'site..example'],
      ['a trailing dot', 'site.example.'],
      ['an e-mail', 'owner@site.example'],
      ['a label over 63 characters', `${'a'.repeat(64)}.example`],
      ['a name over 253 characters', `${'abcdefghi.'.repeat(25)}example`],
    ])('should refuse %s', (_name, entry) => {
      expect(toSiteDomain(entry)).toBeNull();
    });
  });

  describe('parseSiteDomains', () => {
    it('should give the stored form and drop repeats written two ways', () => {
      expect(parseSiteDomains(['сервер-для-1с.рф', CYRILLIC, 'www.site.example'])).toEqual([
        CYRILLIC,
        'www.site.example',
      ]);
    });

    it.each([
      ['not an array', 'site.example'],
      ['an empty list', []],
      ['more than 20 domains', Array.from({ length: 21 }, (_, i) => `s${String(i)}.example`)],
      ['a bad entry among good ones', ['site.example', 'мебель дом сайт']],
      ['an empty entry', ['site.example', '']],
      ['not a string', ['site.example', 42]],
    ])('should refuse %s', (_name, value) => {
      expect(parseSiteDomains(value)).toBeNull();
    });

    it('should accept exactly 20 domains', () => {
      expect(
        parseSiteDomains(Array.from({ length: 20 }, (_, i) => `s${String(i)}.example`))
      ).toHaveLength(20);
    });
  });

  describe('readWizardMarks', () => {
    it('should keep the known steps with a time and skip the rest', () => {
      expect(
        readWizardMarks({ site: '2026-12-01T00:00:00.000Z', bot: true, extra: 'x', group: null })
      ).toEqual({ site: '2026-12-01T00:00:00.000Z' });
    });

    it.each([null, 'site', ['site'], 5])('should give no marks for %j', (value) => {
      expect(readWizardMarks(value)).toEqual({});
    });
  });

  describe('markStepDone', () => {
    it('should mark the step with the time and keep the first time of a marked one', () => {
      const at = new Date('2026-12-11T10:00:00Z');

      expect(markStepDone({}, 'site', at)).toEqual({ site: '2026-12-11T10:00:00.000Z' });
      expect(markStepDone({ site: '2026-12-01T00:00:00.000Z' }, 'site', at)).toEqual({
        site: '2026-12-01T00:00:00.000Z',
      });
    });
  });

  describe('unmarkStep', () => {
    it('should drop the step and keep the others', () => {
      const at = '2026-12-01T00:00:00.000Z';

      expect(unmarkStep({ site: at, bot: at, group: at }, 'group')).toEqual({ site: at, bot: at });
      expect(unmarkStep({ site: at }, 'bot')).toEqual({ site: at });
    });
  });

  describe('getWizardView', () => {
    beforeEach(() => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(null);
    });

    it('should give the username and the name of the saved bot', async () => {
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([]);
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        botUsername: 'mebel_dom_support_bot',
        botName: 'Поддержка Мебель Дом',
      } as Awaited<ReturnType<typeof telegramConnectionRepository.findByProjectId>>);

      const view = await getWizardView(project({}));

      expect(view.bot).toEqual({ username: 'mebel_dom_support_bot', name: 'Поддержка Мебель Дом' });
      expect(telegramConnectionRepository.findByProjectId).toHaveBeenCalledWith(10);
    });

    it('should give the first unmarked step as current and the domains in cyrillic', async () => {
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([
        domainRow(CYRILLIC),
        domainRow('site.example'),
      ]);

      const view = await getWizardView(
        project({
          wizardSteps: { site: '2026-12-01T00:00:00.000Z', bot: '2026-12-01T00:01:00.000Z' },
        })
      );

      expect(view).toEqual({
        projectId: 10,
        name: 'Мебель Дом',
        domains: ['сервер-для-1с.рф', 'site.example'],
        steps: { site: true, bot: true, group: false, snippet: false, 'first-message': false },
        current: 'group',
        bot: null,
      });
    });

    it('should start from the site step when nothing is marked', async () => {
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([]);

      const view = await getWizardView(project({}));

      expect(view.current).toBe('site');
      expect(view.domains).toEqual([]);
    });

    it('should give no current step when every step is marked', async () => {
      vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([]);
      const at = '2026-12-01T00:00:00.000Z';

      const view = await getWizardView(
        project({
          wizardSteps: { site: at, bot: at, group: at, snippet: at, 'first-message': at },
        })
      );

      expect(view.current).toBeNull();
    });
  });

  describe('saveWizardSite', () => {
    beforeEach(() => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(null);
    });

    it('should save name, domains and the site mark, keep later marks and log', async () => {
      const marks = { site: '2026-12-01T00:00:00.000Z', bot: '2026-12-01T00:01:00.000Z' };
      vi.mocked(projectRepository.updateSite).mockImplementation((id, data) =>
        Promise.resolve(project({ id, name: data.name, wizardSteps: data.wizardSteps }))
      );

      const view = await saveWizardSite(project({ wizardSteps: marks }), {
        name: 'Новое имя',
        domains: ['www.site.example', CYRILLIC],
      });

      expect(projectRepository.updateSite).toHaveBeenCalledWith(10, {
        name: 'Новое имя',
        domains: ['www.site.example', CYRILLIC],
        wizardSteps: marks,
      });
      expect(view).toMatchObject({
        name: 'Новое имя',
        domains: ['www.site.example', 'сервер-для-1с.рф'],
        current: 'group',
      });
      expect(logger.info).toHaveBeenCalledWith(
        { accountId: 4, projectId: 10, domains: 2 },
        'Wizard site step saved'
      );
    });

    it('should give the domains in the entered order, not alphabetical', async () => {
      vi.mocked(projectRepository.updateSite).mockImplementation((id) =>
        Promise.resolve(project({ id }))
      );

      const view = await saveWizardSite(project({}), {
        name: 'Сайт',
        domains: ['zeta.example', 'alpha.example'],
      });

      expect(view.domains).toEqual(['zeta.example', 'alpha.example']);
    });

    it('should mark the site step of a project created without it', async () => {
      vi.mocked(projectRepository.updateSite).mockImplementation((id, data) =>
        Promise.resolve(project({ id, wizardSteps: data.wizardSteps }))
      );

      const view = await saveWizardSite(project({}), { name: 'Сайт', domains: ['site.example'] });

      const data = vi.mocked(projectRepository.updateSite).mock.calls[0]?.[1];
      expect(data?.wizardSteps).toEqual({ site: expect.any(String) as string });
      expect(view.current).toBe('bot');
    });
  });
});
