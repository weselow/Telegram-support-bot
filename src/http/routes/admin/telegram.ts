import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { parseBotToken } from '../../../services/wizard-bot.service.js';
import { cancelGroupRelink, getRelinkState, issueGroupCode } from '../../../services/wizard-group.service.js';
import {
  checkTelegramSettings,
  getTelegramSettings,
  getTelegramBotUsername,
  replaceBotToken,
  reportTelegramSettingsFailure,
  type TokenRefusal,
} from '../../../services/telegram-settings.service.js';
import { logger } from '../../../utils/logger.js';
import { getAdminProject } from '../../utils/admin-project.js';

const PATH = '/api/admin/projects/:projectId/telegram';
const REFUSALS: Record<TokenRefusal | 'INVALID_TOKEN', { status: number; message: string }> = {
  INVALID_TOKEN: { status: 400, message: 'Скопируйте токен целиком из @BotFather.' },
  TOKEN_REJECTED: {
    status: 400,
    message: 'Telegram не принял токен. Проверьте, что он скопирован целиком и не отозван.',
  },
  TELEGRAM_UNAVAILABLE: {
    status: 502,
    message: 'Telegram сейчас не отвечает. Попробуйте ещё раз.',
  },
  BOT_NOT_CONNECTED: { status: 409, message: 'Бот ещё не подключён. Откройте мастер настройки.' },
  OTHER_BOT: {
    status: 409,
    message: 'Это токен другого бота. Подойдёт только токен уже подключённого бота.',
  },
  WEBHOOK_FAILED: {
    status: 502,
    message: 'Токен сохранён, но бот не запустился. Повторите проверку.',
  },
};

function refuse(reply: FastifyReply, code: keyof typeof REFUSALS, username?: string | null) {
  const message =
    code === 'OTHER_BOT' && username
      ? `Это токен другого бота. Подойдёт только токен @${username}.`
      : REFUSALS[code].message;
  return reply.code(REFUSALS[code].status).send({ success: false, error: { code, message } });
}

async function handle(request: FastifyRequest, reply: FastifyReply) {
  const project = getAdminProject(request);
  const started = Date.now();
  const context = { projectId: project.id, action: request.method, trace_id: request.id };
  logger.info(context, 'Запрос настроек Telegram');
  try {
    const groupCode = request.url.split('?')[0]?.endsWith('/group/code');
    if (groupCode) {
      if (request.method === 'POST') await issueGroupCode(project.id, { relink: true });
      else await cancelGroupRelink(project.id);
    } else if (request.method === 'PUT') {
      const token = parseBotToken(request.body);
      if (token === null) return await refuse(reply, 'INVALID_TOKEN');
      const refusal = await replaceBotToken(project, token);
      if (refusal === 'OTHER_BOT') {
        return await refuse(reply, refusal, await getTelegramBotUsername(project));
      }
      if (refusal !== null) return await refuse(reply, refusal);
    }
    const data =
      request.method === 'POST' && !groupCode
        ? await checkTelegramSettings(project)
        : await getTelegramSettings(project);
    return await reply.send({ success: true, data: { ...data, relink: await getRelinkState(project.id) } });
  } catch (error) {
    reportTelegramSettingsFailure(error, project.id, 'adminTelegramSettings', 'error');
    return await reply.code(500).send({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Не удалось обработать настройки Telegram.' },
    });
  } finally {
    logger.info(
      { ...context, statusCode: reply.statusCode, duration_ms: Date.now() - started },
      'Запрос настроек Telegram завершён'
    );
  }
}

/** Регистрируется за проверкой принадлежности проекта requireAdminProject. */
export function adminTelegramRoutes(scope: FastifyInstance): void {
  scope.get(PATH, handle);
  scope.post(`${PATH}/check`, handle);
  scope.put(`${PATH}/token`, handle);
  scope.post(`${PATH}/group/code`, handle);
  scope.delete(`${PATH}/group/code`, handle);
}
