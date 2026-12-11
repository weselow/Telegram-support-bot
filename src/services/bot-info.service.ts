/**
 * Сведения о боте проекта для виджета: имя, username и аватар. Бот берётся из
 * реестра ботов по проекту; сведения и аватар кэшируются на час отдельно для
 * каждого проекта.
 *
 * Аватар проксируется: файл скачивается по адресу, в котором стоит токен бота,
 * поэтому адрес не уходит наружу и не пишется в журнал.
 */

import type { Bot } from 'grammy';
import { getProjectBot } from '../bot/bot-registry.js';
import type { BotContext } from '../bot/context.js';
import { logger } from '../utils/logger.js';

export interface BotInfo {
  name: string;
  username: string;
  avatarUrl: string;
}

export interface BotAvatar {
  data: Buffer;
  contentType: string;
}

interface CacheEntry<T> {
  value: T;
  cachedAt: number;
}

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

/** Адрес аватара для виджета — наш прокси, а не адрес файла Telegram */
const AVATAR_PROXY_URL = '/api/chat/bot-avatar';

/**
 * Адрес аватара бота проекта для виджета. С ключом проекта прокси отдаст
 * аватар бота этого проекта, а не проекта №1; адрес у каждого проекта свой,
 * и кэш браузера не подставит картинку одного проекта другому. Без ключа
 * (старая строка вставки, проект №1) — прежний адрес.
 *
 * @param publicKey - ключ проекта из запроса виджета, уже проверенный
 */
export function botAvatarUrl(publicKey?: string): string {
  return publicKey ? `${AVATAR_PROXY_URL}?key=${encodeURIComponent(publicKey)}` : AVATAR_PROXY_URL;
}

const FALLBACK_BOT_INFO: BotInfo = {
  name: 'Поддержка',
  username: '',
  avatarUrl: AVATAR_PROXY_URL,
};

// SVG placeholder for bot without avatar (neutral person silhouette)
const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">
  <circle cx="20" cy="20" r="20" fill="#9CA3AF"/>
  <circle cx="20" cy="15" r="7" fill="#E5E7EB"/>
  <ellipse cx="20" cy="35" rx="12" ry="10" fill="#E5E7EB"/>
</svg>`;

const PLACEHOLDER_AVATAR: BotAvatar = {
  data: Buffer.from(PLACEHOLDER_SVG),
  contentType: 'image/svg+xml',
};

const infoCache = new Map<number, CacheEntry<BotInfo>>();
const avatarCache = new Map<number, CacheEntry<BotAvatar>>();

function freshValue<T>(cache: Map<number, CacheEntry<T>>, projectId: number): T | null {
  const entry = cache.get(projectId);
  if (!entry || Date.now() - entry.cachedAt >= CACHE_TTL_MS) {
    return null;
  }
  return entry.value;
}

/**
 * Сведения о боте проекта с адресом аватара по ключу проекта (botAvatarUrl).
 *
 * @param publicKey - ключ проекта из запроса виджета; нет — запрос без ключа
 */
export async function getBotInfo(projectId: number, publicKey?: string): Promise<BotInfo> {
  const info = await getBotInfoOf(projectId);
  return { ...info, avatarUrl: botAvatarUrl(publicKey) };
}

/**
 * Сведения о боте проекта с кэшем. Бот не запущен или Telegram не ответил —
 * прежние сведения из кэша, если были, иначе запасные.
 */
async function getBotInfoOf(projectId: number): Promise<BotInfo> {
  const cached = freshValue(infoCache, projectId);
  if (cached) {
    return cached;
  }

  const fallback = infoCache.get(projectId)?.value ?? FALLBACK_BOT_INFO;
  const bot = getProjectBot(projectId);
  if (!bot) {
    // Открытый адрес, его может дёргать кто угодно: warn на каждый запрос засорил бы журнал
    logger.debug({ projectId }, 'Project bot is not running, bot info fallback used');
    return fallback;
  }

  try {
    const me = await bot.api.getMe();
    const info: BotInfo = {
      name: me.first_name + (me.last_name ? ` ${me.last_name}` : ''),
      username: me.username,
      avatarUrl: AVATAR_PROXY_URL,
    };
    infoCache.set(projectId, { value: info, cachedAt: Date.now() });

    logger.debug({ projectId, botInfo: info }, 'Bot info cached');
    return info;
  } catch (error) {
    logger.error({ projectId, error }, 'Failed to get bot info');
    return fallback;
  }
}

/**
 * Скачать файл аватара. Ошибка сети не пишется в журнал целиком: в ней может
 * оказаться адрес с токеном бота.
 */
async function downloadAvatar(
  projectId: number,
  token: string,
  filePath: string
): Promise<BotAvatar | null> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'unknown';
    logger.warn({ projectId, reason }, 'Failed to download bot avatar');
    return null;
  }

  if (!response.ok) {
    logger.warn({ projectId, status: response.status }, 'Failed to download bot avatar');
    return null;
  }

  const contentType = response.headers.get('content-type') ?? 'image/jpeg';
  return { data: Buffer.from(await response.arrayBuffer()), contentType };
}

/** Первая фотография профиля бота; null — фотографии нет или её не скачать */
async function loadAvatar(projectId: number, bot: Bot<BotContext>): Promise<BotAvatar | null> {
  const me = await bot.api.getMe();
  const photos = await bot.api.getUserProfilePhotos(me.id, { limit: 1 });
  const fileId = photos.photos[0]?.[0]?.file_id;
  if (photos.total_count === 0 || !fileId) {
    logger.debug({ projectId }, 'Bot has no avatar, using placeholder');
    return null;
  }

  const file = await bot.api.getFile(fileId);
  if (!file.file_path) {
    logger.warn({ projectId }, 'Bot avatar file has no path, using placeholder');
    return null;
  }

  return downloadAvatar(projectId, bot.token, file.file_path);
}

/**
 * Аватар бота проекта с кэшем. Нет аватара, бот не запущен или ошибка —
 * заглушка SVG; заглушка не кэшируется.
 */
export async function getBotAvatar(projectId: number): Promise<BotAvatar> {
  const cached = freshValue(avatarCache, projectId);
  if (cached) {
    return cached;
  }

  const bot = getProjectBot(projectId);
  if (!bot) {
    logger.debug({ projectId }, 'Project bot is not running, avatar placeholder used');
    return PLACEHOLDER_AVATAR;
  }

  try {
    const avatar = await loadAvatar(projectId, bot);
    if (!avatar) {
      return PLACEHOLDER_AVATAR;
    }

    avatarCache.set(projectId, { value: avatar, cachedAt: Date.now() });
    logger.debug({ projectId, size: avatar.data.length }, 'Bot avatar cached');
    return avatar;
  } catch (error) {
    logger.warn({ projectId, error }, 'Failed to get bot avatar, using placeholder');
    return PLACEHOLDER_AVATAR;
  }
}

/**
 * Забыть сведения и аватар бота проекта — при удалении проекта: иначе до
 * часа отдавались бы сведения удалённого бота.
 */
export function forgetProjectBotInfo(projectId: number, reason = 'project deleted'): void {
  infoCache.delete(projectId);
  avatarCache.delete(projectId);
  logger.info({ projectId, reason }, 'Bot info cache dropped');
}

/**
 * Clear cached bot info and avatar of every project (for testing)
 */
export function clearBotInfoCache(): void {
  infoCache.clear();
  avatarCache.clear();
}
