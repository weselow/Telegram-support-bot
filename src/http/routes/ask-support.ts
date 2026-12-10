import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomBytes } from 'crypto';
import { getRedisClient } from '../../config/redis-client.js';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { botFilterHook } from '../middleware/bot-filter.js';
import { getLocationByIp, type DaDataLocation } from '../../services/geoip.service.js';
import { checkIpRateLimit } from '../../services/rate-limit.service.js';
import { resolveClickedPageUrl } from '../utils/page-url.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';

const REDIRECT_PREFIX = 'redirect:';
const REDIRECT_TTL = 60 * 60; // 1 hour in seconds
const SHORT_ID_LENGTH = 8;

/**
 * Query string of the support link.
 *
 * The site adds the address of the page the visitor is on, because the browser
 * cuts the Referer down to the bare domain when the link leads to another site
 * — and then the ticket card names the site instead of the page. Old embed code
 * without the parameter keeps working: the Referer is still the fallback.
 */
type AskSupportRequest = FastifyRequest<{ Querystring: { pageUrl?: string } }>;

export interface RedirectData {
  /** Проект сайта, откуда пришёл посетитель; нет — ссылка создана до 9u9.5.3.3 */
  projectId?: number;
  ip: string;
  sourceUrl: string | null;
  city: string | null;
  geoipResponse: DaDataLocation | null;
  createdAt: string;
}

function generateShortId(): string {
  return randomBytes(SHORT_ID_LENGTH / 2).toString('hex');
}

export function askSupportRoute(fastify: FastifyInstance): void {
  fastify.addHook('onRequest', botFilterHook);

  fastify.get('/ask-support', async (request: AskSupportRequest, reply: FastifyReply) => {
    const ip = request.ip;

    // Check rate limit by IP
    const rateLimitResult = await checkIpRateLimit(ip);
    if (!rateLimitResult.allowed) {
      reply.header('Retry-After', rateLimitResult.resetInSeconds);
      return reply.status(429).send({
        error: 'Too Many Requests',
        retryAfter: rateLimitResult.resetInSeconds,
      });
    }

    const referer = (request.headers.referer ?? request.headers.referrer) as string | undefined;
    const sourceUrl = resolveClickedPageUrl(request.query.pageUrl, referer) ?? null;

    // Get GeoIP data
    const geoResult = await getLocationByIp(ip);

    // Generate short ID and save redirect data
    const shortId = generateShortId();
    const redirectData: RedirectData = {
      // Проект сайта маршрут пока не знает — проект по умолчанию (до 9u9.5.5)
      projectId: DEFAULT_PROJECT_ID,
      ip,
      sourceUrl,
      city: geoResult.city,
      geoipResponse: geoResult.fullResponse,
      createdAt: new Date().toISOString(),
    };

    const redis = getRedisClient();
    const cacheKey = `${REDIRECT_PREFIX}${shortId}`;

    try {
      await redis.setex(cacheKey, REDIRECT_TTL, JSON.stringify(redirectData));
      logger.info({ shortId, ip, referer, sourceUrl }, 'Created redirect entry');
    } catch (error) {
      logger.error({ error, shortId }, 'Failed to save redirect data');
      // Continue anyway - bot will work without extra data
    }

    // Redirect to Telegram deep link
    const telegramUrl = `https://t.me/${env.BOT_USERNAME}?start=${shortId}`;
    return reply.redirect(telegramUrl);
  });
}

/**
 * Что нашлось по короткой ссылке: данные; ничего (нет, устарела, ошибка Redis);
 * ссылка другого проекта — её открыли не в том боте.
 */
export type RedirectLookup =
  | { status: 'found'; data: RedirectData }
  | { status: 'notFound' }
  | { status: 'otherProject' };

const NOT_FOUND: RedirectLookup = { status: 'notFound' };

/**
 * Забрать данные короткой ссылки для бота проекта botProjectId. Ссылка
 * одноразовая, но гасится только в боте своего проекта: открытая в чужом боте,
 * она остаётся. Ссылки без проекта (созданы до 9u9.5.3.3, живут час) принимаются.
 */
export async function getRedirectData(
  shortId: string,
  botProjectId: number
): Promise<RedirectLookup> {
  const redis = getRedisClient();
  const cacheKey = `${REDIRECT_PREFIX}${shortId}`;

  try {
    const stored = await redis.get(cacheKey);
    if (!stored) {
      return NOT_FOUND;
    }

    const linkProjectId = (JSON.parse(stored) as RedirectData).projectId;
    if (linkProjectId !== undefined && linkProjectId !== botProjectId) {
      logger.warn(
        { shortId, botProjectId, linkProjectId },
        'Support link opened in a bot of another project'
      );
      return { status: 'otherProject' };
    }

    // Одноразовая: забирает тот, кто удалил первым
    const claimed = await redis.getdel(cacheKey);
    if (!claimed) {
      return NOT_FOUND;
    }
    return { status: 'found', data: JSON.parse(claimed) as RedirectData };
  } catch (error) {
    logger.error({ error, shortId }, 'Failed to get redirect data');
    return NOT_FOUND;
  }
}
