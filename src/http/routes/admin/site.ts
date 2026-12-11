import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import { parseSiteForm } from '../../../services/admin-project.service.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import {
  getSiteSettingsView,
  saveSiteSettings,
  type SiteSettingsView,
} from '../../../services/site-settings.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';
import { sendSiteFormRefusal, widgetScriptUrl } from './wizard.js';

const SITE_PATH = '/api/admin/projects/:projectId/site';

const NOT_FOUND = { code: 'PROJECT_NOT_FOUND', message: 'Project not found' };

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin site settings: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process site settings request' },
  });
}

/** Ответ с видом вкладки; null — проекта уже нет (удалён, пока шёл запрос) */
function sendView(reply: FastifyReply, view: SiteSettingsView | null) {
  if (view === null) {
    return reply.code(404).send({ success: false, error: NOT_FOUND });
  }
  return reply.send({ success: true, data: view });
}

/** GET — название, домены с сигналом виджета, строка вставки, можно ли удалить */
async function getSite(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const data = await getSiteSettingsView(project, widgetScriptUrl(request));
    return await sendView(reply, data);
  } catch (error) {
    return failInternal(reply, error, 'getSiteSettings', project.id);
  }
}

/** PUT { name, domains } — сохранить название и домены; ответ — тот же вид, что GET */
async function putSite(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const site = parseSiteForm(request.body);
  if ('error' in site) {
    logger.info({ projectId: project.id, reason: site.error }, 'Admin site settings refused');
    return sendSiteFormRefusal(reply, site.error);
  }
  try {
    const data = await saveSiteSettings(project, site, widgetScriptUrl(request));
    if (data !== null) {
      await recordProjectEvent(project.id, { kind: 'SETTINGS', code: 'SITE_SETTINGS_CHANGED', severity: 'INFO' });
    }
    return await sendView(reply, data);
  } catch (error) {
    return failInternal(reply, error, 'saveSiteSettings', project.id);
  }
}

/** Вкладка «Сайт»; регистрируется в области проекта (за requireAdminProject) */
export function adminSiteRoutes(scope: FastifyInstance): void {
  scope.get(SITE_PATH, getSite);
  scope.put(SITE_PATH, putSite);
}
