import type { BotContext } from '../context.js';
import { resolveCallbackHandler } from './resolve.js';
import { phoneConfirmHandler, phoneChangeHandler } from './phone.js';
import { handleOnboardingCallback } from './onboarding.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';

export async function privateCallbackHandler(ctx: BotContext): Promise<void> {
  if (!ctx.callbackQuery?.data) {
    return;
  }

  const data = ctx.callbackQuery.data;

  // Onboarding callbacks
  if (data.startsWith('onboard_phone_')) {
    const handled = await handleOnboardingCallback(ctx);
    if (handled) return;
  }

  if (data.startsWith('resolve:')) {
    return resolveCallbackHandler(ctx);
  }

  if (data.startsWith('phone_confirm:')) {
    return phoneConfirmHandler(ctx);
  }

  if (data.startsWith('phone_change:')) {
    return phoneChangeHandler(ctx);
  }

  await ctx.answerCallbackQuery({
    text: await getVisitorText(ctx.project.projectId, 'callbacks.unknownCommand'),
  });
}
