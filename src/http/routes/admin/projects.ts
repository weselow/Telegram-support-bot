import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  createAccountProject,
  getProjectView,
  listAccountProjects,
  parseProjectName,
} from '../../../services/admin-project.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminSession } from '../../utils/admin-session.js';
import { getAdminProject, requireAdminProject } from '../../utils/admin-project.js';
import { adminMediaRoute } from '../media.routes.js';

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

/** POST /api/admin/projects { name } — новый проект в пределах предела аккаунта */
async function createProject(request: FastifyRequest, reply: FastifyReply) {
  const { account } = getAdminSession(request);
  const name = parseProjectName(request.body);
  if (name === null) {
    return reply.code(400).send({
      success: false,
      error: { code: 'INVALID_NAME', message: 'Name must be 1 to 100 characters' },
    });
  }
  try {
    const project = await createAccountProject(account.id, name);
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

/**
 * Маршруты одного проекта: каждый запрос проходит requireAdminProject.
 * Новый раздел проекта (мастер, настройки, обращения, журнал) регистрирует
 * свои маршруты /api/admin/projects/:projectId/... здесь.
 */
function projectScope(scope: FastifyInstance): void {
  scope.decorateRequest('adminProject', null);
  scope.addHook('preHandler', requireAdminProject);
  scope.get(`${PROJECTS_PATH}/:projectId`, getProject);
  adminMediaRoute(scope);
}

/** Проекты аккаунта; регистрируется в закрытой части админки (за requireAdminSession) */
export async function adminProjectRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(PROJECTS_PATH, listProjects);
  fastify.post(PROJECTS_PATH, createProject);
  await fastify.register(projectScope);
}
