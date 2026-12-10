/**
 * Перенос настроек из окружения в проект №1: связка с Telegram (бот с
 * зашифрованным токеном, группа, состояние «работает»), домены виджета из
 * ALLOWED_ORIGINS (запись * — признак «приём с любых сайтов»), часовой пояс из
 * DISPLAY_TIMEZONE и, если передан, Telegram-номер владельца аккаунта №1.
 *
 * Всё, что берётся из окружения, разбирается до первой записи в базу: неверное
 * значение не оставит перенос наполовину. Записи ALLOWED_ORIGINS без домена
 * («https://», «:8080») пропускаются с предупреждением — как в приложении.
 *
 * Повторный запуск безопасен: записанное не дублируется, пустое заполняется,
 * а значение, которое в базе уже другое, без force не перезаписывается — оно
 * уходит в список расхождений. Токен не попадает ни в отчёт, ни в ошибки.
 *
 * Запускается вручную (migrate-env-to-project.ts), не при старте приложения.
 */

import { DEFAULT_PROJECT_ID } from '../constants/project.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { projectDomainRepository } from '../db/repositories/project-domain.repository.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import { ANY_ORIGIN_ENTRY, toProjectDomain } from '../utils/domain.js';

/** Аккаунт проекта №1 — его создаёт та же миграция */
const DEFAULT_ACCOUNT_ID = 1;

const BOT_TOKEN_PATTERN = /^(\d+):[A-Za-z0-9_-]+$/;
const GROUP_ID_PATTERN = /^-?\d+$/;
const TG_USER_ID_PATTERN = /^\d+$/;

/** Что переносится — значения из окружения */
export interface EnvProjectSource {
  botToken: string;
  botUsername: string;
  supportGroupId: string;
  allowedOrigins: string | undefined;
  timezone: string;
}

export interface EnvToProjectOptions {
  source: EnvProjectSource;
  ownerTgUserId?: bigint | undefined;
  /** Перезаписать значения, которые в базе уже другие */
  force: boolean;
}

export interface EnvToProjectReport {
  /** Что сделано или оставлено как есть — по строке на шаг */
  done: string[];
  /** Что в базе отличается от окружения и не перезаписано (без force) */
  conflicts: string[];
  /** Что из окружения пропущено, но перенос не останавливает */
  warnings: string[];
}

export interface EnvToProjectArgs {
  ownerTgUserId?: bigint | undefined;
  force: boolean;
}

/** Номер бота — часть токена до двоеточия. Сам токен в текст ошибки не попадает. */
export function parseBotIdFromToken(token: string): bigint {
  const match = BOT_TOKEN_PATTERN.exec(token);
  if (!match?.[1]) {
    throw new Error('BOT_TOKEN does not look like a Telegram bot token (<bot id>:<secret>)');
  }
  return BigInt(match[1]);
}

function parseGroupId(value: string): bigint {
  if (!GROUP_ID_PATTERN.test(value)) {
    throw new Error(`SUPPORT_GROUP_ID must be a number, got "${value}"`);
  }
  return BigInt(value);
}

function parseOwnerTgUserId(value: string): bigint {
  if (!TG_USER_ID_PATTERN.test(value)) {
    throw new Error(`--owner-tg-id must be a Telegram user id, got "${value}"`);
  }
  return BigInt(value);
}

/** Разбор аргументов командной строки: --owner-tg-id=<номер> (или через пробел) и --force */
export function parseEnvToProjectArgs(argv: string[]): EnvToProjectArgs {
  const args: EnvToProjectArgs = { force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--') {
      continue;
    } else if (arg === '--force') {
      args.force = true;
    } else if (arg.startsWith('--owner-tg-id=')) {
      args.ownerTgUserId = parseOwnerTgUserId(arg.slice('--owner-tg-id='.length));
    } else if (arg === '--owner-tg-id') {
      i++;
      args.ownerTgUserId = parseOwnerTgUserId(argv[i] ?? '');
    } else {
      throw new Error(`Unknown argument "${arg}". Usage: [--owner-tg-id=<id>] [--force]`);
    }
  }
  return args;
}

interface ValueSync<T> {
  label: string;
  /** Откуда новое значение — для строки о расхождении */
  origin: string;
  current: T | null;
  wanted: T;
  force: boolean;
  write: (value: T) => Promise<unknown>;
  report: EnvToProjectReport;
}

/** Пустое — заполнить, такое же — оставить, другое — перезаписать только с force */
async function syncValue<T>(sync: ValueSync<T>): Promise<void> {
  const { label, current, wanted, report } = sync;
  if (current === wanted) {
    report.done.push(`${label}: без изменений (${String(wanted)})`);
    return;
  }
  if (current !== null && !sync.force) {
    report.conflicts.push(
      `${label}: в базе ${String(current)}, ${sync.origin} ${String(wanted)} — не перезаписано, нужен --force`
    );
    return;
  }
  await sync.write(wanted);
  const was = current === null ? '' : ` вместо ${String(current)}`;
  report.done.push(`${label}: записано ${String(wanted)}${was}`);
}

/** Совпадает ли токен в базе с токеном из окружения; нерасшифровываемый — не совпадает */
async function storedTokenMatches(botToken: string): Promise<boolean> {
  try {
    return (await telegramConnectionRepository.getBotToken(DEFAULT_PROJECT_ID)) === botToken;
  } catch {
    // Расшифровать не вышло (ключ сменили) — для переноса это просто «токен другой»
    return false;
  }
}

interface WantedConnection {
  botId: bigint;
  botUsername: string;
  groupId: bigint;
}

/** Расхождения существующей связки с окружением, по строке на поле; токен не печатается */
async function describeConnectionDiffs(
  source: EnvProjectSource,
  wanted: WantedConnection
): Promise<string[]> {
  const existing = await telegramConnectionRepository.findByProjectId(DEFAULT_PROJECT_ID);
  if (!existing) {
    return [];
  }
  const diffs: string[] = [];
  if (existing.botId !== wanted.botId) {
    diffs.push(`номер бота: в базе ${String(existing.botId)}, в окружении ${String(wanted.botId)}`);
  }
  if (existing.botUsername !== wanted.botUsername) {
    diffs.push(`имя бота: в базе @${existing.botUsername}, в окружении @${wanted.botUsername}`);
  }
  if (!(await storedTokenMatches(source.botToken))) {
    diffs.push('токен бота: в базе другой или не расшифровывается текущим ключом');
  }
  if (existing.groupId !== null && existing.groupId !== wanted.groupId) {
    diffs.push(`группа: в базе ${String(existing.groupId)}, в окружении ${String(wanted.groupId)}`);
  }
  if (existing.status !== 'ACTIVE') {
    diffs.push(`состояние: в базе ${existing.status}, ожидается ACTIVE`);
  }
  return diffs;
}

/** Разбор связки из окружения — до первой записи, чтобы неверное значение не оставило перенос наполовину */
function parseWantedConnection(source: EnvProjectSource): WantedConnection {
  return {
    botId: parseBotIdFromToken(source.botToken),
    botUsername: source.botUsername,
    groupId: parseGroupId(source.supportGroupId),
  };
}

async function syncConnection(
  options: EnvToProjectOptions,
  wanted: WantedConnection,
  report: EnvToProjectReport
): Promise<void> {
  const { source } = options;
  const summary = `бот @${wanted.botUsername} (номер ${String(wanted.botId)}), группа ${String(wanted.groupId)}`;
  const existing = await telegramConnectionRepository.findByProjectId(DEFAULT_PROJECT_ID);

  if (!existing) {
    await telegramConnectionRepository.create({
      projectId: DEFAULT_PROJECT_ID,
      ...wanted,
      botToken: source.botToken,
    });
    report.done.push(`связка с Telegram: создана — ${summary}, состояние ACTIVE`);
    return;
  }

  const diffs = await describeConnectionDiffs(source, wanted);
  if (diffs.length > 0 && !options.force) {
    report.conflicts.push(
      ...diffs.map((diff) => `связка с Telegram, ${diff} — не перезаписано, нужен --force`)
    );
    return;
  }
  if (diffs.length === 0 && existing.groupId !== null) {
    report.done.push(`связка с Telegram: без изменений — ${summary}`);
    return;
  }

  await telegramConnectionRepository.update(DEFAULT_PROJECT_ID, {
    ...wanted,
    botToken: source.botToken,
    ...(existing.status === 'ACTIVE' ? {} : { status: 'ACTIVE' as const }),
  });
  const what =
    diffs.length > 0 ? `перезаписана (--force): ${diffs.join('; ')}` : 'группа заполнена';
  report.done.push(`связка с Telegram: ${what} — ${summary}`);
}

interface WantedDomains {
  /** Домены в том виде, в каком хранятся, без повторов */
  domains: string[];
  /** В ALLOWED_ORIGINS есть * — приём с любых сайтов */
  allowAnyOrigin: boolean;
  /** Записи без домена — как написаны в ALLOWED_ORIGINS */
  skipped: string[];
}

/** Разбор ALLOWED_ORIGINS — до первой записи; записи без домена не роняют перенос */
export function parseWantedDomains(allowedOrigins: string | undefined): WantedDomains {
  const wanted: WantedDomains = { domains: [], allowAnyOrigin: false, skipped: [] };
  const entries = (allowedOrigins ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const entry of entries) {
    const domain = toProjectDomain(entry);
    if (entry === ANY_ORIGIN_ENTRY) {
      wanted.allowAnyOrigin = true;
    } else if (domain === null) {
      wanted.skipped.push(entry);
    } else if (!wanted.domains.includes(domain)) {
      wanted.domains.push(domain);
    }
  }
  return wanted;
}

async function syncDomains(wanted: WantedDomains, report: EnvToProjectReport): Promise<void> {
  if (wanted.domains.length === 0) {
    report.done.push('домены: в ALLOWED_ORIGINS нет доменов — ничего не добавлено');
    return;
  }

  for (const domain of wanted.domains) {
    if (await projectDomainRepository.findByProjectAndDomain(DEFAULT_PROJECT_ID, domain)) {
      report.done.push(`домен ${domain}: уже есть`);
      continue;
    }
    await projectDomainRepository.add(DEFAULT_PROJECT_ID, domain);
    report.done.push(`домен ${domain}: добавлен`);
  }
}

/**
 * Признак «приём с любых сайтов»: * в ALLOWED_ORIGINS включает его. Выключить
 * уже включённый можно только с force — иначе проект молча перестал бы
 * принимать обращения с сайтов, которых нет в списке доменов.
 */
async function syncAllowAnyOrigin(
  options: EnvToProjectOptions,
  current: boolean,
  wanted: boolean,
  report: EnvToProjectReport
): Promise<void> {
  const label = 'приём с любых сайтов';
  if (current === wanted) {
    report.done.push(`${label}: без изменений (${wanted ? 'включён' : 'выключен'})`);
    return;
  }
  if (current && !options.force) {
    report.conflicts.push(
      `${label}: в базе включён, в ALLOWED_ORIGINS нет * — не выключено, нужен --force`
    );
    return;
  }
  await projectRepository.updateAllowAnyOrigin(DEFAULT_PROJECT_ID, wanted);
  report.done.push(
    wanted
      ? `${label}: включён — в ALLOWED_ORIGINS есть *, домен сайта не проверяется`
      : `${label}: выключен (--force) — в ALLOWED_ORIGINS нет *`
  );
}

async function syncProject(
  options: EnvToProjectOptions,
  wantedDomains: WantedDomains,
  report: EnvToProjectReport
): Promise<void> {
  const project = await projectRepository.findById(DEFAULT_PROJECT_ID);
  if (!project) {
    throw new Error(
      `Project #${String(DEFAULT_PROJECT_ID)} not found: apply the migrations first (prisma migrate deploy)`
    );
  }
  await syncAllowAnyOrigin(options, project.allowAnyOrigin, wantedDomains.allowAnyOrigin, report);
  await syncValue({
    label: 'часовой пояс проекта',
    origin: 'в DISPLAY_TIMEZONE',
    current: project.timezone,
    wanted: options.source.timezone,
    force: options.force,
    write: (timezone) => projectRepository.updateTimezone(DEFAULT_PROJECT_ID, timezone),
    report,
  });
}

async function syncOwner(options: EnvToProjectOptions, report: EnvToProjectReport): Promise<void> {
  const account = await accountRepository.findById(DEFAULT_ACCOUNT_ID);
  if (!account) {
    throw new Error(
      `Account #${String(DEFAULT_ACCOUNT_ID)} not found: apply the migrations first (prisma migrate deploy)`
    );
  }
  if (options.ownerTgUserId === undefined) {
    const current = account.tgUserId === null ? 'пусто' : String(account.tgUserId);
    report.done.push(
      `владелец аккаунта №1: номер не передан (--owner-tg-id), оставлено как есть (${current})`
    );
    return;
  }
  await syncValue({
    label: 'Telegram-номер владельца аккаунта №1',
    origin: 'в --owner-tg-id',
    current: account.tgUserId,
    wanted: options.ownerTgUserId,
    force: options.force,
    write: (tgUserId) => accountRepository.updateTgUserId(DEFAULT_ACCOUNT_ID, tgUserId),
    report,
  });
}

export async function migrateEnvToProject(
  options: EnvToProjectOptions
): Promise<EnvToProjectReport> {
  const wanted = parseWantedConnection(options.source);
  const wantedDomains = parseWantedDomains(options.source.allowedOrigins);
  const report: EnvToProjectReport = {
    done: [],
    conflicts: [],
    warnings: wantedDomains.skipped.map(
      (entry) =>
        `ALLOWED_ORIGINS: запись "${entry}" пропущена — в ней нет домена, приложение её тоже не использует`
    ),
  };
  await syncProject(options, wantedDomains, report);
  await syncOwner(options, report);
  await syncConnection(options, wanted, report);
  await syncDomains(wantedDomains, report);
  return report;
}
