import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../../generated/prisma/client.js';

vi.mock('../../config/env.js', () => ({ env: { NODE_ENV: 'development' } }));
vi.mock('../../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { updateSite: vi.fn() },
}));
vi.mock('../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../admin-project.service.js', () => ({ getProjectView: vi.fn() }));
vi.mock('../widget-presence.service.js', () => ({ getWidgetPresence: vi.fn() }));

import { projectRepository } from '../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../db/repositories/project-domain.repository.js';
import { getProjectView } from '../admin-project.service.js';
import { getWidgetPresence } from '../widget-presence.service.js';
import { getSiteSettingsView, saveSiteSettings } from '../site-settings.service.js';

const SCRIPT_URL = 'https://chat.example/chat-widget/chat-widget.js';
const SEEN_AT = '2026-12-11T07:00:00.000Z';
const DOMAINS = ['site.example', 'other.example', 'xn----1-eddldb4czbcgk3p.xn--p1ai'];
const project: Project = {
  id: 10,
  accountId: 4,
  name: 'Сайт',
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
  wizardSteps: { site: '2026-12-01T00:00:00.000Z' },
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
};

describe('site-settings.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getProjectView).mockResolvedValue({
      id: project.id,
      name: project.name,
      domain: DOMAINS[0] ?? null,
      connection: null,
      openTickets: 0,
      deletable: true,
    });
    vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue(
      DOMAINS.map((domain, position) => ({
        id: String(position),
        projectId: project.id,
        domain,
        position,
        createdAt: project.createdAt,
      }))
    );
    vi.mocked(getWidgetPresence).mockResolvedValue(null);
  });

  describe('getSiteSettingsView', () => {
    it.each(['localhost', 'localhost:5174'])(
      'не отмечает домены при сигнале с %s в режиме разработки',
      async (host) => {
        vi.mocked(getWidgetPresence).mockResolvedValue({ host, at: SEEN_AT });

        const view = await getSiteSettingsView(project, SCRIPT_URL);

        expect(view?.domains.map((domain) => domain.lastSeenAt)).toEqual([null, null, null]);
      }
    );

    it.each(['site.example', 'www.site.example', 'WWW.SITE.EXAMPLE', 'www.site.example:8080'])(
      'отмечает только свой домен при сигнале с %s',
      async (host) => {
        vi.mocked(getWidgetPresence).mockResolvedValue({ host, at: SEEN_AT });

        const view = await getSiteSettingsView(project, SCRIPT_URL);

        expect(view?.domains.map((domain) => domain.lastSeenAt)).toEqual([SEEN_AT, null, null]);
      }
    );

    it.each(['notsite.example', 'site.example.foreign.test'])(
      'не отмечает домен при сигнале с похожего адреса %s',
      async (host) => {
        vi.mocked(getWidgetPresence).mockResolvedValue({ host, at: SEEN_AT });

        const view = await getSiteSettingsView(project, SCRIPT_URL);

        expect(view?.domains.map((domain) => domain.lastSeenAt)).toEqual([null, null, null]);
      }
    );

    it('сопоставляет кириллический домен с сигналом в punycode', async () => {
      vi.mocked(getWidgetPresence).mockResolvedValue({
        host: `www.${DOMAINS[2] ?? ''}`,
        at: SEEN_AT,
      });

      const view = await getSiteSettingsView(project, SCRIPT_URL);

      expect(view?.domains[2]).toEqual({ domain: 'сервер-для-1с.рф', lastSeenAt: SEEN_AT });
    });
  });

  describe('saveSiteSettings', () => {
    it('сохраняет настройки без записи прочитанных ранее отметок мастера', async () => {
      const site = { name: 'Новое имя', domains: ['site.example'] };

      await saveSiteSettings(project, site, SCRIPT_URL);

      expect(projectRepository.updateSite).toHaveBeenCalledWith(project.id, site);
      expect(projectRepository.updateSite).toHaveBeenCalledTimes(1);
    });
  });
});
