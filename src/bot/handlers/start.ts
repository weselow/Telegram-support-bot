import type { BotContext } from '../context.js';
import { getRedirectData } from '../../http/routes/ask-support.js';
import { setOnboardingState, type OnboardingState } from '../../services/onboarding.service.js';
import { processLinkToken } from '../../services/web-chat.service.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';
import { notifyVisitorChannels } from '../../channels/notify.js';
import { logger } from '../../utils/logger.js';

const SHORT_ID_PATTERN = /^[0-9a-f]{8}$/i;
const LINK_TOKEN_PATTERN = /^link_[0-9a-f]{32}$/i;

export async function startHandler(ctx: BotContext): Promise<void> {
  const tgUserId = ctx.from?.id;

  if (!tgUserId) {
    return;
  }

  // Check for deep link payload
  const payload = ctx.match as string | undefined;

  // Handle link token (web chat -> Telegram migration)
  if (payload && LINK_TOKEN_PATTERN.test(payload)) {
    await handleLinkToken(ctx, payload);
    return;
  }

  const onboardingState: OnboardingState | null =
    payload && SHORT_ID_PATTERN.test(payload)
      ? await redirectOnboardingState(ctx, tgUserId, payload)
      : { step: 'awaiting_question' };
  if (!onboardingState) {
    return;
  }

  // Start onboarding flow
  await setOnboardingState(ctx.project.projectId, BigInt(tgUserId), onboardingState);

  // Посетителя в базе ещё нет: приветствие — из текстов проекта этого бота
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'welcome'));
}

/**
 * Начало онбординга по короткой ссылке с сайта (/ask-support): откуда пришёл
 * посетитель. null — ссылка сайта другого проекта, посетителю уже ответили:
 * обращение в этом боте не начинаем.
 */
async function redirectOnboardingState(
  ctx: BotContext,
  tgUserId: number,
  payload: string
): Promise<OnboardingState | null> {
  logger.debug({ tgUserId, payload }, 'Processing start with payload');

  const lookup = await getRedirectData(payload, ctx.project.projectId);
  if (lookup.status === 'otherProject') {
    // Посетитель пришёл с кнопки на сайте, а не из виджета — совет про веб-чат его запутает
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'startLink.siteInvalid'));
    return null;
  }
  if (lookup.status === 'notFound') {
    logger.debug({ tgUserId, payload }, 'No redirect data found for payload');
    return { step: 'awaiting_question' };
  }

  const { sourceUrl, city: sourceCity, ip } = lookup.data;
  logger.info({ tgUserId, ip, city: sourceCity }, 'User arrived from website redirect');

  return {
    step: 'awaiting_question',
    ...(sourceUrl && { sourceUrl }),
    ...(sourceCity && { sourceCity }),
    ...(ip && { ip }),
  };
}

async function handleLinkToken(ctx: BotContext, token: string): Promise<void> {
  const tgUserId = ctx.from?.id;
  const tgUsername = ctx.from?.username ?? null;
  const tgFirstName = ctx.from?.first_name ?? 'User';

  if (!tgUserId) {
    return;
  }

  logger.info({ tgUserId, token }, 'Processing Telegram link token');

  // Ссылку принимает только бот проекта посетителя
  const user = await processLinkToken(token, ctx.project.projectId, {
    tgUserId: BigInt(tgUserId),
    tgUsername,
    tgFirstName,
  });

  if (!user) {
    logger.warn({ tgUserId, token }, 'Invalid or expired link token');
    await ctx.reply(await getVisitorText(ctx.project.projectId, 'startLink.webChatInvalid'));
    return;
  }

  const accountName = tgUsername ? `@${tgUsername}` : tgFirstName;
  await notifyVisitorChannels(user, 'notifyChannelLinked', (channel) =>
    channel.notifyChannelLinked?.(user, accountName)
  );

  logger.info({ tgUserId, userId: user.id }, 'Telegram account linked to web session');

  // Send welcome message for web→telegram transition
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'webToTelegram.welcome'));

  // Send phone request message
  await ctx.reply(await getVisitorText(ctx.project.projectId, 'webToTelegram.askPhone'));
}
