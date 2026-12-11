import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../../../config/env.js';
import { captureError } from '../../../config/sentry.js';
import { parseSiteForm, type SiteFormError } from '../../../services/admin-project.service.js';
import {
  getFirstMessageState,
  getSnippetState,
  getWizardView,
  saveWizardSite,
} from '../../../services/wizard.service.js';
import {
  parseBotToken,
  saveWizardBot,
  type BotStepRefusal,
} from '../../../services/wizard-bot.service.js';
import { logger } from '../../../utils/logger.js';
import { getGroupState, issueGroupCode, retryGroupCheck } from '../../../services/wizard-group.service.js';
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

const BOT_STEP_REFUSALS: Record<BotStepRefusal, { status: number; message: string }> = {
  INVALID_TOKEN: { status: 400, message: 'This does not look like a bot token' },
  TOKEN_REJECTED: { status: 400, message: 'Telegram did not accept the bot token' },
  BOT_TAKEN: { status: 409, message: 'This bot is connected to another project' },
  TELEGRAM_UNAVAILABLE: { status: 502, message: 'Telegram did not answer, try again' },
  WEBHOOK_FAILED: { status: 502, message: 'Could not connect the bot to Telegram, try again' },
};

function sendBotRefusal(reply: FastifyReply, code: BotStepRefusal) {
  const { status, message } = BOT_STEP_REFUSALS[code];
  return reply.code(status).send({ success: false, error: { code, message } });
}

/**
 * PUT .../wizard/bot { token } — проверить токен у Telegram, сохранить связку
 * и поставить webhook. Токен не пишется ни в журнал, ни в ответ.
 */
async function saveBot(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const token = parseBotToken(request.body);
  if (token === null) {
    logger.info({ projectId: project.id, reason: 'INVALID_TOKEN' }, 'Wizard bot step refused');
    return sendBotRefusal(reply, 'INVALID_TOKEN');
  }
  try {
    const result = await saveWizardBot(project, token);
    if (typeof result === 'string') {
      logger.info({ projectId: project.id, reason: result }, 'Wizard bot step refused');
      return await sendBotRefusal(reply, result);
    }
    return await reply.send({ success: true, data: result });
  } catch (error) {
    return failInternal(reply, error, 'saveAdminWizardBot', project.id);
  }
}

/** GET состояния группы, POST нового кода и повтор проверки группы. */
async function getGroup(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    return await reply.send({ success: true, data: await getGroupState(project.id) });
  } catch (error) {
    return failInternal(reply, error, 'getAdminWizardGroup', project.id);
  }
}

async function newGroupCode(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const issued = await issueGroupCode(project.id);
    if (issued === 'ALREADY_LINKED') {
      return await reply.code(409).send({
        success: false,
        error: { code: 'GROUP_ALREADY_LINKED', message: 'A group is already linked to this project' },
      });
    }
    return await reply.send({ success: true, data: await getGroupState(project.id) });
  } catch (error) {
    return failInternal(reply, error, 'newAdminWizardGroupCode', project.id);
  }
}

async function checkGroup(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    await retryGroupCheck(project);
    return await reply.send({ success: true, data: await getGroupState(project.id) });
  } catch (error) {
    return failInternal(reply, error, 'checkAdminWizardGroup', project.id);
  }
}

/**
 * Адрес скрипта виджета — для кода вставки, который остаётся на чужих сайтах
 * навсегда. Берётся с домена виджета (WIDGET_DOMAIN), без него — с домена
 * сервиса, а без обоих — с адреса, по которому открыт кабинет
 */
export function widgetScriptUrl(request: FastifyRequest): string {
  const domain = env.WIDGET_DOMAIN ?? env.SUPPORT_DOMAIN;
  const origin = domain ? `https://${domain}` : `${request.protocol}://${request.host}`;
  return `${origin}/chat-widget/chat-widget.js`;
}

/** GET .../wizard/snippet — строка вставки и сигнал виджета; сигнал с адреса проекта отмечает шаг */
async function getSnippet(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    const data = await getSnippetState(project, widgetScriptUrl(request));
    return await reply.send({ success: true, data });
  } catch (error) {
    return failInternal(reply, error, 'getAdminWizardSnippet', project.id);
  }
}

/** GET .../wizard/first-message — дошло ли первое сообщение с сайта до группы */
async function getFirstMessage(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  try {
    return await reply.send({ success: true, data: await getFirstMessageState(project) });
  } catch (error) {
    return failInternal(reply, error, 'getAdminWizardFirstMessage', project.id);
  }
}

/** Маршруты мастера в области проекта */
export function adminWizardRoutes(scope: FastifyInstance): void {
  scope.get(WIZARD_PATH, getWizard);
  scope.put(`${WIZARD_PATH}/site`, saveSite);
  scope.put(`${WIZARD_PATH}/bot`, saveBot);
  scope.get(`${WIZARD_PATH}/group`, getGroup);
  scope.post(`${WIZARD_PATH}/group/code`, newGroupCode);
  scope.post(`${WIZARD_PATH}/group/check`, checkGroup);
  scope.get(`${WIZARD_PATH}/snippet`, getSnippet);
  scope.get(`${WIZARD_PATH}/first-message`, getFirstMessage);
}
