import { InlineKeyboard, type Context } from 'grammy';
import { env } from '../../config/env.js';
import { captureError } from '../../config/sentry.js';
import {
  decideLogin,
  openLoginLink,
  type DecisionResult,
  type LoginRequestInfo,
} from '../../services/admin-login.service.js';
import { formatDateTime } from '../../utils/datetime.js';
import { logger } from '../../utils/logger.js';

/** Начало ссылки входа: /start login_<токен> */
const LOGIN_PAYLOAD_PREFIX = 'login_';

/** Кнопки подтверждения: admin_login:ok|no:<номер запроса> */
export const LOGIN_DECISION_PATTERN = /^admin_login:(ok|no):([A-Za-z0-9_-]{22})$/;

const TEXT = {
  intro:
    'Это служебный бот сервиса онлайн-чата. Через него входят в кабинет.\n\n' +
    'Чтобы войти, откройте страницу входа и нажмите «Войти через Telegram».',
  expired:
    'Ссылка для входа устарела или неверна. Она действует 5 минут.\n\n' +
    'Получите новую ссылку на странице входа.',
  reused:
    'Эта ссылка для входа уже использована — повторно она не действует.\n\n' +
    'Если вход не завершён, получите новую ссылку на странице входа.',
  confirmed: 'Вход подтверждён. Вернитесь на страницу — кабинет откроется сам.',
  pending:
    'Вход подтверждён. Доступа к кабинету пока нет: на странице можно оставить заявку, ' +
    'мы сообщим здесь, когда её примут.',
  blocked: 'Доступ к кабинету закрыт. Если это ошибка — напишите в поддержку сервиса.',
  rejected:
    'Вход отклонён, ссылка больше не действует. Если это были не вы — ничего делать не нужно.',
  foreign: 'Подтвердить этот вход может только тот, кто открыл ссылку.',
  decided: 'Ответ на этот запрос уже получен.',
  failed: 'Не получилось обработать вход. Попробуйте ещё раз через минуту.',
} as const;

/** Браузер и система из User-Agent — коротко, чтобы человек узнал свой компьютер */
export function describeUserAgent(userAgent: string | null): string {
  if (!userAgent) {
    return 'неизвестный браузер';
  }
  const browsers: [RegExp, string][] = [
    [/YaBrowser\//, 'Яндекс Браузер'],
    [/Edg\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Firefox\//, 'Firefox'],
    [/Chrome\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ];
  const systems: [RegExp, string][] = [
    [/Android/, 'Android'],
    [/iPhone|iPad/, 'iOS'],
    [/Windows/, 'Windows'],
    [/Mac OS X/, 'macOS'],
    [/Linux/, 'Linux'],
  ];
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1] ?? 'браузер';
  const system = systems.find(([pattern]) => pattern.test(userAgent))?.[1];
  return system ? `${browser}, ${system}` : browser;
}

function confirmationText(request: LoginRequestInfo): string {
  return [
    'Войти в кабинет?',
    '',
    `Запрос создан ${formatDateTime(request.createdAt, env.DISPLAY_TIMEZONE)}`,
    `${describeUserAgent(request.userAgent)}, IP ${request.ip}`,
    '',
    'Если вход начали не вы — нажмите «Это не я», и ссылка перестанет действовать.',
  ].join('\n');
}

function confirmationKeyboard(requestId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('Войти', `admin_login:ok:${requestId}`)
    .text('Это не я', `admin_login:no:${requestId}`);
}

function reportFailure(error: unknown, action: string, tgUserId: number | undefined): void {
  logger.error({ error, tgUserId }, 'Service bot could not handle admin login');
  captureError(error, { action, tgUserId });
}

/**
 * /start в служебном боте. С ссылкой входа — спросить подтверждение кнопками;
 * без неё или с мусором — объяснить, как войти.
 */
export async function serviceStartHandler(ctx: Context): Promise<void> {
  const payload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
  const from = ctx.from;
  if (!from || !payload.startsWith(LOGIN_PAYLOAD_PREFIX)) {
    logger.info(
      { tgUserId: from?.id, hasPayload: payload !== '' },
      'Service bot start without login link'
    );
    await ctx.reply(TEXT.intro);
    return;
  }
  try {
    const result = await openLoginLink(payload.slice(LOGIN_PAYLOAD_PREFIX.length), BigInt(from.id));
    if (result.status !== 'opened') {
      await ctx.reply(TEXT[result.status]);
      return;
    }
    await ctx.reply(confirmationText(result.request), {
      reply_markup: confirmationKeyboard(result.request.requestId),
    });
  } catch (error) {
    reportFailure(error, 'openAdminLoginLink', from.id);
    await ctx.reply(TEXT.failed);
  }
}

function decisionText(result: DecisionResult): string {
  if (result.status === 'confirmed') {
    return result.account.status === 'PENDING' ? TEXT.pending : TEXT.confirmed;
  }
  return TEXT[result.status];
}

/** Окончательный ответ заменяет вопрос с кнопками; отказ «чужому» — только всплывающей подсказкой */
async function showDecision(ctx: Context, result: DecisionResult): Promise<void> {
  const text = decisionText(result);
  if (result.status === 'foreign') {
    await ctx.answerCallbackQuery({ text, show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(text);
}

/** Кнопки «Войти» и «Это не я» под вопросом о входе */
export async function loginDecisionHandler(ctx: Context): Promise<void> {
  const match = LOGIN_DECISION_PATTERN.exec(ctx.callbackQuery?.data ?? '');
  const from = ctx.from;
  if (!match || !from) {
    await ctx.answerCallbackQuery();
    return;
  }
  const [, choice, requestId = ''] = match;
  const user = {
    id: from.id,
    username: from.username,
    firstName: from.first_name,
    lastName: from.last_name,
  };
  try {
    const result = await decideLogin(requestId, user, choice === 'ok' ? 'confirm' : 'reject');
    await showDecision(ctx, result);
  } catch (error) {
    reportFailure(error, 'decideAdminLogin', from.id);
    await ctx.answerCallbackQuery({ text: TEXT.failed, show_alert: true });
  }
}

/** Любое другое сообщение в личке служебного бота */
export async function serviceIntroHandler(ctx: Context): Promise<void> {
  await ctx.reply(TEXT.intro);
}
