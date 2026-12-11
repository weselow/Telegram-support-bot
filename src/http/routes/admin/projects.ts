import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { adminSummaryRoutes } from './summary.js';
import { captureError } from '../../../config/sentry.js';
import {
  createAccountProject,
  deleteAccountProject,
  getProjectView,
  listAccountProjects,
  parseSiteForm,
} from '../../../services/admin-project.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminSession } from '../../utils/admin-session.js';
import { getAdminProject, requireAdminProject } from '../../utils/admin-project.js';
import { adminWizardRoutes, sendSiteFormRefusal } from './wizard.js';
import { adminMediaRoute } from '../media.routes.js';
import { adminWidgetSettingsRoutes } from './widget-settings.js';
import { adminTimingRoutes } from './timing.js';
import { adminTelegramRoutes } from './telegram.js';
import { adminTextsRoutes } from './texts.js';
import { adminLeadsRoutes } from './leads.js';
import { adminTicketsRoutes } from './tickets.js';
import { adminLogsRoutes } from './logs.js';
import { adminSiteRoutes } from './site.js';

const PROJECTS_PATH = '/api/admin/projects';

function failInternal(reply: FastifyReply, error: unknown, action: string, context: object) {
  logger.error({ error, ...context }, `Admin projects: ${action} failed`);
  captureError(error, { action, ...context });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process projects request' },
  });
}

/** GET /api/admin/projects — проекты аккаунта и его предел */
async function listProjects(request: FastifyRequest, reply: FastifyReply) {
  const { account } = getAdminSession(request);
  try {
    const data = await listAccountProjects(account);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'listAdminProjects', { accountId: account.id });
  }
}

/**
 * POST /api/admin/projects { name, domains } — новый проект из первого шага
 * мастера, в пределах предела аккаунта
 */
async function createProject(request: FastifyRequest, reply: FastifyReply) {
  const { account } = getAdminSession(request);
  const site = parseSiteForm(request.body);
  if ('error' in site) {
    return sendSiteFormRefusal(reply, site.error);
  }
  try {
    const project = await createAccountProject(account.id, site);
    if (!project) {
      return await reply.code(409).send({
        success: false,
        error: { code: 'PROJECT_LIMIT_REACHED', message: 'Project limit reached' },
      });
    }
    return await reply.code(201).send({ success: true, data: project });
  } catch (error) {
    return failInternal(reply, error, 'createAdminProject', { accountId: account.id });
  }
}

/** GET /api/admin/projects/:projectId — один проект (шапка кабинета) */
async function getProject(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  try {
    const project = await getProjectView(id);
    if (!project) {
      return await reply.code(404).send({
        success: false,
        error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
      });
    }
    return await reply.send({ success: true, data: project });
  } catch (error) {
    return failInternal(reply, error, 'getAdminProject', { projectId: id });
  }
}

const DELETE_REFUSALS = {
  protected: {
    status: 409,
    code: 'PROJECT_PROTECTED',
    message: 'This project cannot be deleted',
  },
  'name-mismatch': {
    status: 400,
    code: 'CONFIRM_NAME_MISMATCH',
    message: 'Confirm name does not match the project name',
  },
  'not-found': { status: 404, code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
} as const;

/** DELETE /api/admin/projects/:projectId { confirmName } — удалить проект целиком */
async function deleteProject(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const result = await deleteAccountProject(project, request.body);
    if (result !== 'deleted') {
      const { status, code, message } = DELETE_REFUSALS[result];
      return await reply.code(status).send({ success: false, error: { code, message } });
    }
    return await reply.send({ success: true, data: { id: project.id } });
  } catch (error) {
    return failInternal(reply, error, 'deleteAdminProject', {
      accountId: project.accountId,
      projectId: project.id,
    });
  }
}

/**
 * Маршруты одного проекта: каждый запрос проходит requireAdminProject.
 * Новый раздел проекта (мастер, настройки, обращения, журнал) регистрирует
 * свои маршруты /api/admin/projects/:projectId/... здесь.
 */
function projectScope(scope: FastifyInstance): void {
  scope.decorateRequest('adminProject', null);
  scope.addHook('preHandler', requireAdminProject);
  scope.get(`${PROJECTS_PATH}/:projectId`, getProject);
  scope.delete(`${PROJECTS_PATH}/:projectId`, deleteProject);
  adminWizardRoutes(scope);
  adminMediaRoute(scope);
  adminWidgetSettingsRoutes(scope);
  adminTimingRoutes(scope);
  adminTelegramRoutes(scope);
  adminTextsRoutes(scope);
  adminLeadsRoutes(scope);
  adminSummaryRoutes(scope);
  adminTicketsRoutes(scope);
  adminLogsRoutes(scope);
  adminSiteRoutes(scope);
}

/** Проекты аккаунта; регистрируется в закрытой части админки (за requireAdminSession) */
export async function adminProjectRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(PROJECTS_PATH, listProjects);
  fastify.post(PROJECTS_PATH, createProject);
  await fastify.register(projectScope);
}
