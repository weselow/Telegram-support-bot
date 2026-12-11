import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  getServiceSettingsView,
  parseServiceSettings,
  saveServiceSettings,
} from '../../../services/service-settings.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminSession } from '../../utils/admin-session.js';

/**
 * Настройки сервиса: тексты для посетителя по умолчанию и общие подстановки.
 * Раздел владельца сервиса — регистрировать только за requireServiceOwner.
 */

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {}
) {
  return reply.code(status).send({ success: false, error: { code, message, ...details } });
}

/** Сбой базы: в журнал и Sentry, человеку — «попробуйте позже» */
function sendFailure(reply: FastifyReply, error: unknown, action: string) {
  logger.error({ error, action }, 'Service settings request failed');
  captureError(error, { action });
  return sendError(reply, 500, 'INTERNAL_ERROR', 'Could not complete the request, try again');
}

/** GET /api/admin/service/settings — подстановки, тексты и сколько проектов их переписали */
async function readSettings(_request: FastifyRequest, reply: FastifyReply) {
  try {
    return await reply.send({ success: true, data: await getServiceSettingsView() });
  } catch (error) {
    return sendFailure(reply, error, 'getServiceSettings');
  }
}

/** PUT /api/admin/service/settings { substitutions, texts } — сохранить целиком */
async function saveSettings(request: FastifyRequest, reply: FastifyReply) {
  const parsed = parseServiceSettings(request.body);
  if (parsed.status === 'invalid') {
    return sendError(reply, 400, 'INVALID_SERVICE_SETTINGS', 'Field is not valid', {
      field: parsed.field,
    });
  }
  if (parsed.status === 'unknown_placeholders') {
    return sendError(reply, 400, 'UNKNOWN_PLACEHOLDERS', 'Texts use unknown placeholders', {
      texts: parsed.texts,
    });
  }
  if (parsed.status === 'broken') {
    return sendError(
      reply,
      400,
      'BROKEN_SERVICE_TEXTS',
      'Texts cannot be sent to the visitor as written',
      {
        texts: parsed.texts,
      }
    );
  }
  try {
    const accountId = getAdminSession(request).account.id;
    return await reply.send({
      success: true,
      data: await saveServiceSettings(accountId, parsed.input),
    });
  } catch (error) {
    return sendFailure(reply, error, 'saveServiceSettings');
  }
}

/** Настройки сервиса: регистрировать только за requireServiceOwner */
export function adminServiceSettingsRoutes(fastify: FastifyInstance): void {
  fastify.get('/api/admin/service/settings', readSettings);
  fastify.put('/api/admin/service/settings', saveSettings);
}
