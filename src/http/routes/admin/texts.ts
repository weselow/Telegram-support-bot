import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { captureError } from '../../../config/sentry.js';
import {
  getProjectTextsView,
  parseProjectTexts,
  saveProjectTexts,
  type ProjectTextsParse,
} from '../../../services/project-texts.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

/**
 * Вкладка «Тексты»: свои тексты проекта для посетителя. Приветствие чата на
 * сайте сюда не входит — оно правится на вкладке «Виджет».
 */

const TEXTS_PATH = '/api/admin/projects/:projectId/texts';

type TextsRefusal = Exclude<ProjectTextsParse, { status: 'ok' }>;

/** Код и сообщение отказа; что именно не годится, перечислено в detailsOf */
const REFUSALS = {
  invalid: { code: 'INVALID_PROJECT_TEXTS', message: 'Project texts are invalid' },
  unknown_placeholders: { code: 'UNKNOWN_PLACEHOLDERS', message: 'Texts use unknown placeholders' },
  broken: {
    code: 'BROKEN_PROJECT_TEXTS',
    message: 'Texts cannot be sent to the visitor as written',
  },
  edited_elsewhere: {
    code: 'TEXT_EDITED_ELSEWHERE',
    message: 'The welcome of the site chat is edited on the "Widget" tab',
  },
} as const;

/** Что не годится: имя поля или тексты по ключам с описанием проблемы */
function detailsOf(refusal: TextsRefusal): Record<string, unknown> {
  if (refusal.status === 'invalid') {
    return { field: refusal.field };
  }
  return refusal.status === 'edited_elsewhere' ? {} : { texts: refusal.texts };
}

function refuse(reply: FastifyReply, refusal: TextsRefusal, projectId: number) {
  logger.info({ projectId, refusal: refusal.status }, 'Admin project texts rejected');
  return reply.code(400).send({
    success: false,
    error: { ...REFUSALS[refusal.status], ...detailsOf(refusal) },
  });
}

function failInternal(reply: FastifyReply, error: unknown, action: string, projectId: number) {
  logger.error({ error, projectId }, `Admin project texts: ${action} failed`);
  captureError(error, { action, projectId });
  return reply.code(500).send({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Failed to process project texts request' },
  });
}

/** GET — свои тексты проекта или тексты сервиса, по группам экрана */
async function getTexts(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const data = await getProjectTextsView(project);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'getProjectTexts', project.id);
  }
}

/**
 * PUT { texts: { <ключ>: <текст> } } — сохранить изменённые тексты; пустая строка
 * убирает свой текст.
 */
async function putTexts(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const parsed = parseProjectTexts(request.body);
  if (parsed.status !== 'ok') {
    return refuse(reply, parsed, project.id);
  }
  try {
    const data = await saveProjectTexts(project, parsed.texts);
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'saveProjectTexts', project.id);
  }
}

/** Вкладка «Тексты»; регистрируется в области проекта (за requireAdminProject) */
export function adminTextsRoutes(scope: FastifyInstance): void {
  scope.get(TEXTS_PATH, getTexts);
  scope.put(TEXTS_PATH, putTexts);
}
