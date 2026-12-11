import { Api, GrammyError } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import type { Project, TelegramConnection } from '../generated/prisma/client.js';
import { connectProjectBot } from '../bot/bot-registry.js';
import { telegramErrorFields, withDeadline } from '../bot/telegram-calls.js';
import { captureError } from '../config/sentry.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { logger } from '../utils/logger.js';
import { forgetProjectBotInfo } from './bot-info.service.js';
import { recordProjectEvent } from './project-event.service.js';
import {
  getWizardView,
  markStepDone,
  readWizardMarks,
  unmarkStep,
  type WizardMarks,
  type WizardView,
} from './wizard.service.js';

/**
 * Шаг «Бот» мастера: токен проверяется у Telegram (getMe), связка с ботом
 * сохраняется (токен — только шифром, это делает репозиторий), бот проекта
 * запускается и получает webhook. Шаг отмечается только после всего этого.
 *
 * Токен не пишется ни в журнал, ни в Sentry, ни в ответ: в журнал идут номер
 * и адрес бота, ошибки Telegram — через telegramErrorFields.
 */

/** Токен: номер бота, двоеточие и секрет из латиницы, цифр, _ и - */
const BOT_TOKEN_PATTERN = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/;

/** Попыток getMe: временный отказ (сеть, 429, 5xx) повторяется один раз */
const GET_ME_ATTEMPTS = 2;
/** Пауза перед повтором getMe */
const GET_ME_RETRY_PAUSE_MS = 1_000;

/** Почему шаг не пройден */
export type BotStepRefusal =
  /** Не похоже на токен — Telegram не спрашивали */
  | 'INVALID_TOKEN'
  /** Telegram не принял токен: не скопирован целиком или отозван */
  | 'TOKEN_REJECTED'
  /** Telegram не ответил и после повтора */
  | 'TELEGRAM_UNAVAILABLE'
  /** Бот уже подключён к другому проекту */
  | 'BOT_TAKEN'
  /** Связка сохранена, но бот не запустился или webhook не встал */
  | 'WEBHOOK_FAILED';

/** Токен из тела запроса { token }; null — его нет или он не похож на токен */
export function parseBotToken(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('token' in body)) {
    return null;
  }
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  return BOT_TOKEN_PATTERN.test(token) ? token : null;
}

interface StepContext {
  accountId: number;
  projectId: number;
}

/** Отказ Telegram по самому токену (4xx, кроме 429), а не временная беда */
function isTokenRefusal(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code >= 400 &&
    error.error_code < 500 &&
    error.error_code !== 429
  );
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type GetMeOutcome = UserFromGetMe | 'TOKEN_REJECTED' | 'TELEGRAM_UNAVAILABLE';

/** Одна попытка getMe; null — временный отказ, его стоит повторить */
async function tryGetMe(
  api: Api,
  context: StepContext,
  last: boolean
): Promise<GetMeOutcome | null> {
  const startedAt = Date.now();
  try {
    const me = await withDeadline((signal) => api.getMe(signal));
    logger.info(
      { ...context, botId: me.id, duration_ms: Date.now() - startedAt },
      'Bot token checked'
    );
    return me;
  } catch (error) {
    const fields = {
      ...context,
      ...telegramErrorFields(error),
      duration_ms: Date.now() - startedAt,
    };
    if (isTokenRefusal(error)) {
      logger.info(fields, 'Telegram rejected the bot token');
      return 'TOKEN_REJECTED';
    }
    if (!last) {
      logger.warn(fields, 'Could not check the bot token, retrying');
      return null;
    }
    logger.error(fields, 'Could not check the bot token');
    captureError(error, { action: 'checkWizardBotToken', ...context });
    return 'TELEGRAM_UNAVAILABLE';
  }
}

/** Бот токена по ответу Telegram; временный отказ повторяется один раз с паузой */
export async function askTelegram(token: string, context: StepContext): Promise<GetMeOutcome> {
  const api = new Api(token);
  for (let attempt = 1; ; attempt++) {
    const outcome = await tryGetMe(api, context, attempt >= GET_ME_ATTEMPTS);
    if (outcome !== null) {
      return outcome;
    }
    await pause(GET_ME_RETRY_PAUSE_MS);
  }
}

/** Нарушение уникальности в Prisma: бота успели подключить к другому проекту */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

/** Бот, проверенный у Telegram, и его токен */
interface CheckedBot {
  me: UserFromGetMe;
  token: string;
}

/**
 * Записать связку: новую или поверх прежней. Другой бот — группа прежнего
 * отвязывается (новый бот в ней не состоит), связка снова рабочая. Тот же бот —
 * группа остаётся; отозванный прежде токен — связка снова рабочая.
 */
async function storeConnection(
  projectId: number,
  current: TelegramConnection | null,
  { me, token }: CheckedBot
): Promise<void> {
  const bot = { botId: BigInt(me.id), botUsername: me.username, botName: me.first_name };
  if (!current) {
    await telegramConnectionRepository.create({ projectId, ...bot, botToken: token });
    return;
  }
  const botChanged = current.botId !== bot.botId;
  await telegramConnectionRepository.update(projectId, {
    ...bot,
    botToken: token,
    ...(botChanged ? { groupId: null, groupTitle: null } : {}),
    ...(botChanged || current.status === 'TOKEN_REVOKED' ? { status: 'ACTIVE' as const } : {}),
  });
}

/**
 * Сохранить связку; false — бот занят другим проектом (в том числе если его
 * подключили между проверкой и записью: botId уникален в базе).
 */
async function saveConnection(
  projectId: number,
  current: TelegramConnection | null,
  checked: CheckedBot
): Promise<boolean> {
  const owner = await telegramConnectionRepository.findByBotId(BigInt(checked.me.id));
  if (owner !== null && owner.projectId !== projectId) {
    return false;
  }
  try {
    await storeConnection(projectId, current, checked);
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) {
      return false;
    }
    throw error;
  }
}

/** Запустить бота с webhook; false — не вышло (в журнале и Sentry, без токена) */
async function connectBot(context: StepContext): Promise<boolean> {
  try {
    await connectProjectBot(context.projectId);
    return true;
  } catch (error) {
    logger.error({ ...context, ...telegramErrorFields(error) }, 'Could not connect the wizard bot');
    captureError(error, { action: 'connectWizardBot', ...context });
    return false;
  }
}

/**
 * Сохранить шаг «Бот»: проверить токен у Telegram, записать связку, запустить
 * бота с webhook и отметить шаг. Повтор с токеном того же бота — обновление
 * (например, новый токен после отзыва старого). Смена бота снимает отметку
 * шага «Группа»: новый бот в прежней группе не состоит. Не встал webhook —
 * связка остаётся записанной, отметка шага снимается; повтор шага безвреден.
 */
export async function saveWizardBot(
  project: Project,
  token: string
): Promise<WizardView | BotStepRefusal> {
  const context: StepContext = { accountId: project.accountId, projectId: project.id };
  const me = await askTelegram(token, context);
  if (typeof me === 'string') {
    return me;
  }
  const current = await telegramConnectionRepository.findByProjectId(project.id);
  if (!(await saveConnection(project.id, current, { me, token }))) {
    logger.info({ ...context, botId: me.id }, 'Bot is already connected to another project');
    return 'BOT_TAKEN';
  }
  forgetProjectBotInfo(project.id, 'bot saved in wizard');

  const botChanged = current !== null && current.botId !== BigInt(me.id);
  const marks: WizardMarks = botChanged
    ? unmarkStep(readWizardMarks(project.wizardSteps), 'group')
    : readWizardMarks(project.wizardSteps);
  if (!(await connectBot(context))) {
    await projectRepository.updateWizardSteps(project.id, unmarkStep(marks, 'bot'));
    return 'WEBHOOK_FAILED';
  }
  const updated = await projectRepository.updateWizardSteps(project.id, markStepDone(marks, 'bot'));
  await recordProjectEvent(project.id, { kind: 'BOT', code: 'BOT_CONNECTED', severity: 'INFO' });
  logger.info({ ...context, botId: me.id, botChanged }, 'Wizard bot step saved');
  return getWizardView(updated);
}
