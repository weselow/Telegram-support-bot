import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import { parseSiteForm, type SiteFormError } from '../../../services/admin-project.service.js';
import { getWizardView, saveWizardSite } from '../../../services/wizard.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

/**
 * Мастер подключения проекта. Маршруты регистрируются в области проекта
 * (projects.ts), за requireAdminProject: чужой проект — 404 PROJECT_NOT_FOUND.
 * Первый шаг для нового проекта — POST /api/admin/projects.
 */

const WIZARD_PATH = '/api/admin/projects/:projectId/wizard';

const SITE_FORM_MESSAGES: Record<SiteFormError, string> = {
  INVALID_NAME: 'Name must be 1 to 100 characters',
  INVALID_DOMAIN: 'Domains must be 1 to 20 site addresses',
};

/** 400 с кодом отказа формы сайта (название или домены) */
export function sendSiteFormRefusal(reply: FastifyReply, code: SiteFormError) {
  return reply.code(400).send({
    success: false,
    error: { code, message: SITE_FORM_MESSAGES[code] },
  });
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin wizard: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process wizard request' },
  });
}

/** GET .../wizard — какие шаги пройдены и с какого продолжать, название и домены */
async function getWizard(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const data = await getWizardView(project);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'getAdminWizard', project.id);
  }
}

/** PUT .../wizard/site { name, domains } — сохранить шаг «Сайт» созданного проекта */
async function saveSite(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const site = parseSiteForm(request.body);
  if ('error' in site) {
    logger.info({ projectId: project.id, reason: site.error }, 'Wizard site step refused');
    return sendSiteFormRefusal(reply, site.error);
  }
  try {
    const data = await saveWizardSite(project, site);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'saveAdminWizardSite', project.id);
  }
}

/** Маршруты мастера в области проекта */
export function adminWizardRoutes(scope: FastifyInstance): void {
  scope.get(WIZARD_PATH, getWizard);
  scope.put(`${WIZARD_PATH}/site`, saveSite);
}
