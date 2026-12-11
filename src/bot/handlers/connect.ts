import type { BotContext } from '../context.js';
import { connectGroupByCode } from '../../services/wizard-group.service.js';

const CODE_PATTERN = /^\/connect(?:@[A-Za-z0-9_]+)?\s+([A-HJ-KM-NP-Z2-9]{8})\s*$/i;

const INVALID_CODE_TEXT = 'Неверный код. Получите новый код в кабинете.';

/** /connect КОД принимается и из ещё не привязанной группы. */
export async function connectHandler(ctx: BotContext): Promise<void> {
  const code = CODE_PATTERN.exec(ctx.message?.text ?? '')?.[1]?.toUpperCase();
  if (!code || !ctx.from || !ctx.chat) {
    await ctx.reply(INVALID_CODE_TEXT);
    return;
  }
  const outcome = await connectGroupByCode({
    code,
    projectId: ctx.project.projectId,
    chatId: ctx.chat.id,
    chatType: ctx.chat.type,
    fromId: ctx.from.id,
    botId: ctx.me.id,
    api: ctx.api,
  });
  if (outcome === 'INVALID_CODE') await ctx.reply(INVALID_CODE_TEXT);
  else if (outcome === 'EXPIRED') await ctx.reply('Код устарел. Получите новый код в кабинете.');
  else if (outcome === 'LINKED') await ctx.reply('Группа подключена к проекту.');
}
