import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  getTimingView,
  parseTimingSettings,
  resetTimingSettings,
  saveTimingSettings,
  type TimingRefusal,
} from '../../../services/timing-settings.service.js';
import { logger } from '../../../utils/logger.js';
import { recordProjectEvent } from '../../../services/project-event.service.js';
import { getAdminProject } from '../../utils/admin-project.js';
import { getAdminSession } from '../../utils/admin-session.js';

const TIMING_PATH = '/api/admin/projects/:projectId/timing';

const REFUSALS: Record<TimingRefusal, { code: string; message: string }> = {
  invalid: { code: 'INVALID_TIMING_SETTINGS', message: 'Timing settings are invalid' },
  order: {
    code: 'TIMING_ORDER',
    message: 'Reminders must go in order: first, second, then the senior message',
  },
  'unknown-senior': {
    code: 'UNKNOWN_SENIOR',
    message: 'The senior must be the account owner or an admin of the support group',
  },
};

function refuse(reply: FastifyReply, refusal: TimingRefusal, projectId: number) {
  logger.info({ projectId, refusal }, 'Admin timing settings rejected');
  return reply.code(400).send({ success: false, error: REFUSALS[refusal] });
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin timing settings: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process timing settings request' },
  });
}

/** GET — сроки, часовой пояс, старший и кандидаты в старшие */
async function getTiming(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const { account } = getAdminSession(request);
  try {
    const data = await getTimingView(project, account);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'getTimingSettings', project.id);
  }
}

/** PUT { все поля } — сохранить сроки, часовой пояс и старшего */
async function putTiming(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const { account } = getAdminSession(request);
  const settings = parseTimingSettings(request.body);
  if ('error' in settings) {
    return refuse(reply, settings.error, project.id);
  }
  try {
    const data = await saveTimingSettings(project, account, settings);
    if (data === 'unknown-senior') {
      return await refuse(reply, data, project.id);
    }
    await recordProjectEvent(project.id, { kind: 'SETTINGS', code: 'TIMING_SETTINGS_CHANGED', severity: 'INFO' });
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'saveTimingSettings', project.id);
  }
}

/** DELETE — вернуть значения по умолчанию */
async function deleteTiming(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const { account } = getAdminSession(request);
  try {
    const data = await resetTimingSettings(project, account);
    await recordProjectEvent(project.id, { kind: 'SETTINGS', code: 'TIMING_SETTINGS_RESET', severity: 'INFO' });
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'resetTimingSettings', project.id);
  }
}

/** Вкладка «Сроки»; регистрируется в области проекта (за requireAdminProject) */
export function adminTimingRoutes(scope: FastifyInstance): void {
  scope.get(TIMING_PATH, getTiming);
  scope.put(TIMING_PATH, putTiming);
  scope.delete(TIMING_PATH, deleteTiming);
}
