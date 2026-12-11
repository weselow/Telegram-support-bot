import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import { getSummary } from '../../../services/summary.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

async function summary(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const { period = '7d' } = request.query as Record<string, unknown>;
  if (period !== '7d' && period !== '30d') {
    return reply.code(400).send({ success: false, error: {
      code: 'INVALID_SUMMARY_PERIOD', message: 'Выберите период 7 или 30 дней',
    } });
  }
  const startedAt = Date.now();
  const context = { projectId: project.id, period, trace_id: request.id };
  logger.info(context, 'Запрошена сводка проекта');
  try {
    const data = await getSummary(project, period);
    logger.info({ ...context, duration_ms: Date.now() - startedAt }, 'Сводка проекта подсчитана');
    return await reply.send({ success: true, data });
  } catch (error) {
    logger.error({ ...context, error, duration_ms: Date.now() - startedAt }, 'Не удалось подсчитать сводку проекта');
    captureError(error, { ...context, action: 'getAdminSummary' });
    return reply.code(500).send({ success: false, error: {
      code: 'INTERNAL_ERROR', message: 'Не удалось загрузить сводку',
    } });
  }
}

/** За общей проверкой принадлежности проекта requireAdminProject. */
export function adminSummaryRoutes(scope: FastifyInstance): void {
  scope.get('/api/admin/projects/:projectId/summary', summary);
}
