import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Project } from '../../generated/prisma/client.js';
import { captureError } from '../../config/sentry.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { logger } from '../../utils/logger.js';
import { getAdminSession } from './admin-session.js';

/**
 * Общая проверка «проект принадлежит аккаунту сессии» для всех маршрутов
 * /api/admin/projects/:projectId*. Маршрут проекта регистрируется в области
 * под requireAdminProject и берёт проект геттером getAdminProject.
 */

declare module 'fastify' {
  interface FastifyRequest {
    adminProject: Project | null;
  }
}

/** Наибольший номер, который помещается в столбец projects.id (int4) */
const MAX_PROJECT_ID = 2_147_483_647;

/** Номер проекта из адреса: целое положительное без ведущих нулей; иначе null */
export function parseProjectId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    return null;
  }
  const id = Number(value);
  return id <= MAX_PROJECT_ID ? id : null;
}

function projectIdParam(request: FastifyRequest): unknown {
  const params = request.params;
  return typeof params === 'object' && params !== null && 'projectId' in params
    ? params.projectId
    : undefined;
}

/** Нет проекта, он чужой или номер кривой — ответ один и тот же: не выдаём, что проект есть */
function sendProjectNotFound(reply: FastifyReply) {
  return reply.code(404).send({
    success: false,
    error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
  });
}

/**
 * Хук preHandler: проект из адреса принадлежит аккаунту сессии — иначе 404
 * PROJECT_NOT_FOUND. Особых прав нет ни у кого, владелец сервиса тоже видит
 * только свои проекты. Стоит после requireAdminSession.
 */
export async function requireAdminProject(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const { account } = getAdminSession(request);
  const projectId = parseProjectId(projectIdParam(request));
  if (projectId === null) {
    return sendProjectNotFound(reply);
  }
  let project: Project | null;
  try {
    project = await projectRepository.findById(projectId);
  } catch (error) {
    logger.error({ error, accountId: account.id, projectId }, 'Could not check project owner');
    captureError(error, { action: 'checkAdminProject', accountId: account.id, projectId });
    return reply.code(500).send({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to check project' },
    });
  }
  if (!project || project.accountId !== account.id) {
    logger.info({ accountId: account.id, projectId }, 'Admin project not found or foreign');
    return sendProjectNotFound(reply);
  }
  request.adminProject = project;
}

/** Проект запроса в маршруте за requireAdminProject */
export function getAdminProject(request: FastifyRequest): Project {
  if (!request.adminProject) {
    throw new Error('Admin project route registered without requireAdminProject');
  }
  return request.adminProject;
}
