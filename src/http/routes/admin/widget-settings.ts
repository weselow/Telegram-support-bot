import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  getWidgetSettingsView,
  parseWidgetSettings,
  saveWidgetSettings,
} from '../../../services/widget-settings.service.js';
import { logger } from '../../../utils/logger.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import { getAdminProject } from '../../utils/admin-project.js';

const WIDGET_SETTINGS_PATH = '/api/admin/projects/:projectId/widget-settings';

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin widget settings: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process widget settings request' },
  });
}

/** GET — настройки вида виджета и имя с картинкой бота для образца */
async function getSettings(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const data = await getWidgetSettingsView(project);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'getWidgetSettings', project.id);
  }
}

/** PUT { все поля настроек } — заменить настройки вида виджета */
async function putSettings(request: FastifyRequest, reply: FastifyReply) {
  const { id } = getAdminProject(request);
  const settings = parseWidgetSettings(request.body);
  if (!settings) {
    logger.info({ projectId: id }, 'Admin widget settings rejected: invalid body');
    return reply.code(400).send({
      success: false,
      error: { code: 'INVALID_WIDGET_SETTINGS', message: 'Widget settings are invalid' },
    });
  }
  try {
    const data = await saveWidgetSettings(id, settings);
    await recordProjectEvent(id, { kind: 'SETTINGS', code: 'WIDGET_SETTINGS_CHANGED', severity: 'INFO' });
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'saveWidgetSettings', id);
  }
}

/** Вид виджета проекта; регистрируется в области проекта (за requireAdminProject) */
export function adminWidgetSettingsRoutes(scope: FastifyInstance): void {
  scope.get(WIDGET_SETTINGS_PATH, getSettings);
  scope.put(WIDGET_SETTINGS_PATH, putSettings);
}
