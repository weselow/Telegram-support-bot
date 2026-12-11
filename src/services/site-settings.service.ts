import type { Project } from '../generated/prisma/client.js';
import { projectDomainRepository } from '../db/repositories/project-domain.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { isOriginAllowed } from '../utils/cors.js';
import { toUnicodeHost } from '../utils/domain.js';
import { logger } from '../utils/logger.js';
import { getProjectView, type ProjectView } from './admin-project.service.js';
import type { SiteForm } from './wizard.service.js';
import { getWidgetPresence, type WidgetPresence } from './widget-presence.service.js';

/**
 * Вкладка «Сайт»: название проекта, домены с сигналом виджета и строка
 * вставки. Правка здесь не трогает отметки мастера — настройки открывают
 * уже после него.
 */

/** Домен проекта, каким его видит кабинет */
export interface SiteDomainView {
  /** Для показа: кириллица — кириллицей */
  domain: string;
  /** Когда виджет последний раз отмечался на этом домене (ISO); null — не отмечался или Redis не ответил */
  lastSeenAt: string | null;
}

/** Вкладка «Сайт», какой её видит кабинет */
export interface SiteSettingsView {
  name: string;
  domains: SiteDomainView[];
  publicKey: string;
  /** Адрес скрипта виджета для строки вставки */
  scriptUrl: string;
  /** false — проект удалить нельзя (проект №1), кабинет не показывает кнопку */
  deletable: boolean;
  /** Проект для панели удаления */
  project: ProjectView;
}

/**
 * Сигнал виджета пришёл с этого домена или его поддомена — та же проверка,
 * что пускает виджет на сайт. Отметка одна на проект, поэтому «на связи»
 * стоят все домены списка, под которые попадает последний адрес.
 */
function isSeenOn(presence: WidgetPresence, domain: string): boolean {
  return isOriginAllowed(`https://${presence.host}`, domain);
}

async function readPresence(projectId: number): Promise<WidgetPresence | null> {
  try {
    return await getWidgetPresence(projectId);
  } catch (error) {
    logger.warn({ error, projectId }, 'Site settings: widget signal unavailable');
    return null;
  }
}

/** Вид вкладки; null — проекта уже нет (удалён, пока шёл запрос) */
export async function getSiteSettingsView(
  project: Pick<Project, 'id' | 'publicKey'>,
  scriptUrl: string
): Promise<SiteSettingsView | null> {
  const [summary, domains, presence] = await Promise.all([
    getProjectView(project.id),
    projectDomainRepository.findByProjectId(project.id),
    readPresence(project.id),
  ]);
  if (summary === null) {
    return null;
  }
  return {
    name: summary.name,
    domains: domains.map((entry) => ({
      domain: toUnicodeHost(entry.domain),
      lastSeenAt: presence !== null && isSeenOn(presence, entry.domain) ? presence.at : null,
    })),
    publicKey: project.publicKey,
    scriptUrl,
    deletable: summary.deletable,
    project: summary,
  };
}

/**
 * Сохранить название и домены — ровно присланные, уже проверенные
 * (parseSiteForm). Отметки мастера записываются те же, что были. Виджет
 * видит новые домены не позже чем через 30 секунд (срок кэша widget-project.ts).
 */
export async function saveSiteSettings(
  project: Project,
  site: SiteForm,
  scriptUrl: string
): Promise<SiteSettingsView | null> {
  await projectRepository.updateSite(project.id, { ...site, wizardSteps: project.wizardSteps ?? {} });
  logger.info(
    { accountId: project.accountId, projectId: project.id, domains: site.domains.length },
    'Site settings saved'
  );
  return getSiteSettingsView(project, scriptUrl);
}
