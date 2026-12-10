import { Bot, GrammyError, HttpError } from 'grammy';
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

/**
 * Бот проекта №1 для исходящих вызовов из сервисов и фоновых задач. Обновления
 * он не принимает — их принимают экземпляры из реестра (bot-registry.ts).
 * Уйдёт, когда сервисы начнут брать бота проекта из реестра (9u9.5.3).
 */
export const bot = new Bot(env.BOT_TOKEN);

function isSupportGroup(chat: { type: string; id: number } | undefined): boolean {
  return chat?.type === 'supergroup' && String(chat.id) === env.SUPPORT_GROUP_ID;
}

function registerPrivateHandlers(instance: Bot): void {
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

function registerSupportGroupHandlers(instance: Bot): void {
  // Handle /history command in support group
  instance.command('history').filter((ctx) => isSupportGroup(ctx.chat), historyHandler);

  // Handle support group messages (topic → user)
  instance.on('message').filter((ctx) => isSupportGroup(ctx.chat), supportMessageHandler);

  // Handle callback queries (status buttons in support group)
  instance.on('callback_query:data').filter((ctx) => isSupportGroup(ctx.chat), callbackHandler);

  // Handle edited messages in support group (support → user DM)
  instance.on('edit:text').filter((ctx) => isSupportGroup(ctx.chat), supportEditHandler);
  instance.on('edit:caption').filter((ctx) => isSupportGroup(ctx.chat), supportEditHandler);
}

/** Чей это бот — в каждой записи об ошибке: при многих ботах иначе не понять */
export interface BotOwner {
  projectId: number;
  connectionId: string;
}

function registerErrorHandler(instance: Bot, owner: BotOwner): void {
  instance.catch((err) => {
    const context = { ...owner, updateId: err.ctx.update.update_id };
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
 * проекта. /start — первым, раньше общего обработчика сообщений. Внутри лички и
 * внутри группы порядок прежний; между собой они не пересекаются — фильтры по
 * типу чата взаимоисключающие.
 */
export function registerHandlers(instance: Bot, owner: BotOwner): void {
  instance.command('start', startHandler);
  registerSupportGroupHandlers(instance);
  registerPrivateHandlers(instance);
  registerErrorHandler(instance, owner);
}
