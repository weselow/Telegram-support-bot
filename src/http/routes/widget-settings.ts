import type { FastifyInstance, FastifyRequest } from 'fastify';
import { captureError } from '../../config/sentry.js';
import { getPublicWidgetSettings } from '../../services/widget-settings.service.js';
import { logger } from '../../utils/logger.js';
import { openWidgetRequest } from '../utils/widget-project.js';

/**
 * Совпадает с CORS_METHODS чата: предварительный запрос на /api/chat/* отвечает
 * общий обработчик OPTIONS из chat.ts
 */
const CORS_METHODS = 'GET, POST, OPTIONS';

/**
 * GET /api/chat/widget-settings — вид виджета проекта ключа (без ключа — проект №1).
 * Тот же доступ, что у остальных адресов чата: ключ и Origin проверяет openWidgetRequest.
 */
export function widgetSettingsRoute(fastify: FastifyInstance): void {
  fastify.get('/api/chat/widget-settings', async (request: FastifyRequest, reply) => {
    const project = await openWidgetRequest(request, reply, CORS_METHODS);
    if (!project) {
      return reply;
    }

    // Ключ уже проверен openWidgetRequest: с ним адрес аватара ведёт на бота этого проекта
    const { key } = request.query as { key?: string };
    try {
      const data = await getPublicWidgetSettings(project.id, key);
      // Сохранённое в кабинете должно быть видно с первой же загрузки страницы
      reply.header('Cache-Control', 'no-cache');
      return await reply.send({ success: true, data });
    } catch (error) {
      logger.error({ error, projectId: project.id }, 'Failed to get widget settings');
      captureError(error, { action: 'getPublicWidgetSettings', projectId: project.id });
      return reply.status(500).send({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to get widget settings' },
      });
    }
  });
}
