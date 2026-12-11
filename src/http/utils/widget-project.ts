import type { FastifyReply, FastifyRequest } from 'fastify';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../db/repositories/project-domain.repository.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import type { Project } from '../../generated/prisma/client.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';
import { captureError } from '../../config/sentry.js';
import {
  isHttpOrigin,
  isOriginAllowedForProject,
  type ProjectOriginPolicy,
} from '../../utils/cors.js';
import { logger } from '../../utils/logger.js';
import { recordProjectEvent } from '../../services/project-event.service.js';
import { checkKeyRateLimit } from '../../services/rate-limit.service.js';
import { recordForeignWidgetHost } from '../../services/widget-presence.service.js';

/** Публичный ключ проекта: 'pk_' и 32 шестнадцатеричных знака (правило базы projects_public_key_format) */
const PUBLIC_KEY_PATTERN = /^pk_[0-9a-f]{32}$/;

/**
 * Кэш «ключ → проект с доменами». Срок записи 30 секунд: смена доменов или
 * признака «любые сайты» в админке доходит до проверки Origin не позже чем
 * через 30 секунд, сброса кэша при правке нет. Неизвестные ключи верного вида
 * тоже кэшируются, но на 10 секунд: роботы, перебирающие ключи, не идут
 * каждым запросом в базу, а новый проект начинает работать не позже чем
 * через 10 секунд после того, как его ключ спросили до создания.
 */
const CACHE_TTL_MS = 30 * 1000;
/** Срок записи «ключ неизвестен» */
const UNKNOWN_KEY_TTL_MS = 10 * 1000;
/** Предел записей; при переполнении вытесняется самая старая */
const CACHE_MAX_ENTRIES = 1000;
/** Запись кэша для запросов без ключа — проекта №1 */
const NO_KEY = '';

/** Проект, которому адресован запрос виджета, с тем, что нужно проверке Origin */
export interface WidgetProject extends ProjectOriginPolicy {
  id: number;
}

interface CacheEntry {
  /** null — ключ неизвестен */
  project: WidgetProject | null;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** Запись кэша; undefined — записи нет или она устарела */
function cachedEntry(cacheKey: string): CacheEntry | undefined {
  const entry = cache.get(cacheKey);
  if (entry && Date.now() >= entry.expiresAt) {
    cache.delete(cacheKey);
    return undefined;
  }
  return entry;
}

function remember(cacheKey: string, project: WidgetProject | null): void {
  const ttl = project ? CACHE_TTL_MS : UNKNOWN_KEY_TTL_MS;
  // Map хранит порядок вставки: первая запись — самая старая
  cache.delete(cacheKey);
  cache.set(cacheKey, { project, expiresAt: Date.now() + ttl });
  if (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
}

async function withDomains(project: Project): Promise<WidgetProject> {
  const domains = await projectDomainRepository.findByProjectId(project.id);
  return {
    id: project.id,
    allowAnyOrigin: project.allowAnyOrigin,
    domains: domains.map((entry) => entry.domain),
  };
}

async function loadProject(
  cacheKey: string,
  find: () => Promise<Project | null>
): Promise<WidgetProject | null> {
  const cached = cachedEntry(cacheKey);
  if (cached) {
    return cached.project;
  }
  const project = await find();
  const loaded = project ? await withDomains(project) : null;
  remember(cacheKey, loaded);
  return loaded;
}

async function loadDefaultProject(): Promise<WidgetProject> {
  const project = await loadProject(NO_KEY, () => projectRepository.findById(DEFAULT_PROJECT_ID));
  if (!project) {
    throw new Error('Default project not found');
  }
  return project;
}

/**
 * Проект запроса виджета по параметру адреса key. Ключа нет — проект №1: так
 * работает старая строка вставки боевых сайтов. null — ключ не того вида или
 * неизвестен. Ошибка базы пробрасывается.
 */
export async function resolveWidgetProject(request: FastifyRequest): Promise<WidgetProject | null> {
  const key = (request.query as { key?: unknown } | undefined)?.key;
  if (key === undefined) {
    return loadDefaultProject();
  }

  const project =
    typeof key === 'string' && PUBLIC_KEY_PATTERN.test(key)
      ? await loadProject(key, () => projectRepository.findByPublicKey(key))
      : null;
  if (!project) {
    // Открытый адрес, ключи перебирают роботы: warn засорил бы журнал
    logger.debug({ url: request.url }, 'Widget request with unknown project key');
  }
  return project;
}

/** true — сессия есть и принадлежит другому проекту, чем проект ключа */
export async function isSessionOfOtherProject(
  sessionId: string,
  projectId: number
): Promise<boolean> {
  const user = await userRepository.findByWebSessionId(sessionId);
  return user !== null && user.projectId !== projectId;
}

/**
 * Забыть проект ключа — при удалении проекта: виджет удалённого проекта
 * получает отказ сразу, а не через 30 секунд срока записи.
 */
export function forgetWidgetProject(publicKey: string, projectId: number): void {
  cache.delete(publicKey);
  logger.info({ projectId, reason: 'project deleted' }, 'Widget project cache entry dropped');
}

/** Сбросить кэш проектов (для тестов) */
export function clearWidgetProjectCache(): void {
  cache.clear();
}

/** Заголовки CORS ответа виджету; Access-Control-Allow-Origin — сам Origin, не * */
function setWidgetCorsHeaders(reply: FastifyReply, origin: string, methods: string): void {
  reply.header('Access-Control-Allow-Origin', origin);
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Allow-Methods', methods);
  reply.header('Access-Control-Allow-Headers', 'Content-Type');
  reply.header('Access-Control-Max-Age', '86400');
  reply.header('Vary', 'Origin');
}

/**
 * Проект запроса виджета; null — отказ уже отправлен: 500 при сбое базы,
 * 404 WIDGET_KEY_UNKNOWN при неизвестном ключе (через onUnknownKey).
 */
async function findWidgetProject(
  request: FastifyRequest,
  reply: FastifyReply,
  onUnknownKey: () => unknown
): Promise<WidgetProject | null> {
  let project: WidgetProject | null;
  try {
    project = await resolveWidgetProject(request);
  } catch (error) {
    logger.error({ error, url: request.url }, 'Failed to resolve widget project');
    captureError(error, { action: 'resolveWidgetProject' });
    await reply.status(500).send({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to resolve project' },
    });
    return null;
  }

  if (!project) {
    await onUnknownKey();
  }
  return project;
}

function sendKeyUnknown(reply: FastifyReply) {
  return reply.status(404).send({
    success: false,
    error: { code: 'WIDGET_KEY_UNKNOWN', message: 'Unknown widget key' },
  });
}

/**
 * Отказ по неизвестному ключу, который виджет сможет прочесть. Виджет шлёт
 * Content-Type: application/json, поэтому перед каждым запросом идёт
 * предварительный (OPTIONS): он обязан ответить 2xx, иначе браузер оборвёт
 * запрос сетевой ошибкой. Поэтому OPTIONS — 204, сам запрос — 404, оба с
 * заголовками CORS для http(s) Origin. Раскрывается только «ключ неизвестен»:
 * тот же 404 видит любой клиент вне браузера.
 */
function refuseUnknownKey(request: FastifyRequest, reply: FastifyReply, methods: string) {
  const origin = request.headers.origin;
  if (origin !== undefined && isHttpOrigin(origin)) {
    setWidgetCorsHeaders(reply, origin, methods);
  }
  if (request.method === 'OPTIONS') {
    return reply.status(204).send();
  }
  return sendKeyUnknown(reply);
}

/** Адрес сайта из Origin: имя и порт; null — Origin не разбирается */
function hostOfOrigin(origin: string): string | null {
  try {
    return new URL(origin).host || null;
  } catch {
    return null;
  }
}

/**
 * Событие журнала «виджет открыт с чужого домена» и запомненный адрес сайта
 * (его показывает мастер). Источник — внешний запрос, поэтому не чаще раза в
 * минуту на проект (до записи); вызывать только когда Origin есть. Не бросает:
 * сбой записи уходит в журнал и Sentry, а отказ чужому сайту (403 или закрытие
 * веб-сокета) зовущий отправляет всё равно.
 */
export async function recordForeignOrigin(projectId: number, origin: string): Promise<void> {
  try {
    const limit = await checkKeyRateLimit(`widget-foreign-origin:${String(projectId)}`, {
      maxRequests: 1,
      windowSeconds: 60,
    });
    if (!limit.allowed) return;
    const host = hostOfOrigin(origin);
    if (host !== null) await recordForeignWidgetHost(projectId, host);
    await recordProjectEvent(projectId, {
      kind: 'WIDGET',
      code: 'WIDGET_FOREIGN_ORIGIN',
      severity: 'WARNING',
    });
  } catch (error) {
    logger.error({ error, projectId }, 'Failed to record foreign widget origin');
    captureError(error, { action: 'recordForeignOrigin', projectId });
  }
}

/**
 * Проект запроса виджета и заголовки CORS для него. null — запросу отказано,
 * ответ уже отправлен: 404 WIDGET_KEY_UNKNOWN (предварительный запрос — 204),
 * 403 CORS_ERROR или 500. Access-Control-Allow-Origin — всегда сам Origin
 * запроса, не *.
 *
 * @param methods - значение Access-Control-Allow-Methods маршрута
 */
export async function openWidgetRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  methods: string
): Promise<WidgetProject | null> {
  const project = await findWidgetProject(request, reply, () =>
    refuseUnknownKey(request, reply, methods)
  );
  if (!project) {
    return null;
  }

  const origin = request.headers.origin;
  if (origin === undefined || !isOriginAllowedForProject(origin, project)) {
    if (origin !== undefined) await recordForeignOrigin(project.id, origin);
    await reply.status(403).send({
      success: false,
      error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
    });
    return null;
  }

  setWidgetCorsHeaders(reply, origin, methods);
  return project;
}

/**
 * Проект публичного запроса виджета (картинка аватара) без проверки Origin:
 * тег img страницы самого сервиса шлёт запрос без Origin, а отдаётся то, что
 * и так открыто. Origin http(s) есть — Access-Control-Allow-Origin = Origin
 * (без Allow-Credentials: crossOrigin='anonymous' их не шлёт) и Vary: Origin,
 * чтобы общий кэш не отдал ответ одного сайта другому. null — отказ уже
 * отправлен: 404 WIDGET_KEY_UNKNOWN или 500.
 */
export async function openPublicWidgetRequest(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<WidgetProject | null> {
  const project = await findWidgetProject(request, reply, () => sendKeyUnknown(reply));
  if (!project) {
    return null;
  }

  const origin = request.headers.origin;
  if (origin !== undefined && isHttpOrigin(origin)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
  }
  return project;
}
