import { Bot, GrammyError, HttpError, type NextFunction } from 'grammy';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { captureError } from '../config/sentry.js';
import { startHandler } from './handlers/start.js';
import { privateMessageHandler } from './handlers/message.js';
import { supportMessageHandler } from './handlers/support.js';
import { callbackHandler } from './handlers/callback.js';
import { privateEditHandler, supportEditHandler } from './handlers/edit.js';
import { privateCallbackHandler } from './handlers/private-callback.js';
import { contactHandler } from './handlers/phone.js';
import { historyHandler } from './handlers/history.js';
import { connectHandler } from './handlers/connect.js';
import { myChatMemberHandler } from './handlers/my-chat-member.js';
import type { BotContext, ProjectScope } from './context.js';

/**
 * Бот проекта №1 для исходящих вызовов из сервисов и фоновых задач. Обновления
 * он не принимает — их принимают экземпляры из реестра (bot-registry.ts).
 * Уйдёт, когда сервисы начнут брать бота проекта из реестра (9u9.5.3).
 */
export const bot = new Bot(env.BOT_TOKEN);

/** Группа поддержки — только группа проекта этого бота; у проекта без группы её нет */
function isSupportGroup(ctx: BotContext): boolean {
  return ctx.chat?.type === 'supergroup' && ctx.chat.id === ctx.project.groupId;
}

function isGroupChat(ctx: BotContext): boolean {
  return ctx.chat?.type === 'group' || ctx.chat?.type === 'supergroup';
}

/** Проект бота — в контекст каждого обновления, до всех обработчиков */
function provideProject(project: Readonly<ProjectScope>) {
  return (ctx: BotContext, next: NextFunction): Promise<void> => {
    ctx.project = project;
    return next();
  };
}

/**
 * Группа, которая не группа поддержки проекта (чужая, или у проекта группы
 * нет), дальше не проходит: ни один обработчик не примет её за группу
 * поддержки этого бота.
 */
async function ignoreForeignGroups(ctx: BotContext, next: NextFunction): Promise<void> {
  if (isGroupChat(ctx) && !isSupportGroup(ctx)) {
    logger.debug(
      {
        projectId: ctx.project.projectId,
        connectionId: ctx.project.connectionId,
        chatId: ctx.chat?.id,
        groupId: ctx.project.groupId,
      },
      'Update from a group other than the project support group ignored'
    );
    return;
  }
  await next();
}

function registerPrivateHandlers(instance: Bot<BotContext>): void {
  // Handle private messages (DM)
  instance.on('message').filter((ctx) => ctx.chat.type === 'private', privateMessageHandler);

  // Handle callback queries in private chat (resolve, phone confirm/change)
  instance
    .on('callback_query:data')
    .filter((ctx) => ctx.chat?.type === 'private', privateCallbackHandler);

  // Handle contact sharing in private chat
  instance.on('message:contact').filter((ctx) => ctx.chat.type === 'private', contactHandler);

  // Handle edited messages in private chat (user → topic)
  instance.on('edit:text').filter((ctx) => ctx.chat.type === 'private', privateEditHandler);
  instance.on('edit:caption').filter((ctx) => ctx.chat.type === 'private', privateEditHandler);
}

function registerSupportGroupHandlers(instance: Bot<BotContext>): void {
  // Handle /history command in support group
  instance.command('history').filter(isSupportGroup, historyHandler);

  // Handle support group messages (topic → user)
  instance.on('message').filter(isSupportGroup, supportMessageHandler);

  // Handle callback queries (status buttons in support group)
  instance.on('callback_query:data').filter(isSupportGroup, callbackHandler);

  // Handle edited messages in support group (support → user DM)
  instance.on('edit:text').filter(isSupportGroup, supportEditHandler);
  instance.on('edit:caption').filter(isSupportGroup, supportEditHandler);
}

/** Чей это бот — в каждой записи об ошибке: при многих ботах иначе не понять */
function registerErrorHandler(instance: Bot<BotContext>, project: Readonly<ProjectScope>): void {
  instance.catch((err) => {
    const context = {
      projectId: project.projectId,
      connectionId: project.connectionId,
      updateId: err.ctx.update.update_id,
    };
    logger.error(context, 'Error while handling update');

    const e = err.error;
    if (e instanceof GrammyError) {
      captureError(e, { ...context, description: e.description, action: 'grammyError' });
      logger.error({ ...context, description: e.description }, 'Error in request');
    } else if (e instanceof HttpError) {
      captureError(e, { ...context, action: 'httpError' });
      logger.error({ ...context, error: e.message }, 'Could not contact Telegram');
    } else {
      captureError(e, { ...context, action: 'unknownError' });
      logger.error({ ...context, error: e }, 'Unknown error');
    }
  });
}

/**
 * Обработчики обновлений и перехват ошибок — одни и те же для бота любого
 * проекта; проект бота каждый обработчик берёт из ctx.project. Первым — проект
 * в контекст, затем /connect до отсева чужих групп, /start — раньше общего обработчика
 * сообщений. Внутри лички и внутри группы порядок прежний; между собой они не
 * пересекаются — фильтры по типу чата взаимоисключающие.
 */
export function registerHandlers(instance: Bot<BotContext>, project: Readonly<ProjectScope>): void {
  instance.use(provideProject(project));
  instance.on('my_chat_member', myChatMemberHandler);
  instance.command('connect').filter(isGroupChat, connectHandler);
  instance.use(ignoreForeignGroups);
  instance.command('start', startHandler);
  registerSupportGroupHandlers(instance);
  registerPrivateHandlers(instance);
  registerErrorHandler(instance, project);
}
