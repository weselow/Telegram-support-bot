import type { FastifyReply, FastifyRequest } from 'fastify';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../db/repositories/project-domain.repository.js';
import { userRepository } from '../../db/repositories/user.repository.js';
import type { Project } from '../../generated/prisma/client.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';
import { captureError } from '../../config/sentry.js';
import { isOriginAllowedForProject, type ProjectOriginPolicy } from '../../utils/cors.js';
import { logger } from '../../utils/logger.js';

/** Публичный ключ проекта: 'pk_' и 32 шестнадцатеричных знака (правило базы projects_public_key_format) */
const PUBLIC_KEY_PATTERN = /^pk_[0-9a-f]{32}$/;

/**
 * Кэш «ключ → проект с доменами». Срок записи 30 секунд: смена доменов или
 * признака «любые сайты» в админке доходит до проверки Origin не позже чем
 * через 30 секунд, сброса кэша при правке нет. Неизвестные ключи не
 * кэшируются — роботы, перебирающие ключи, не вытеснят настоящие проекты.
 */
const CACHE_TTL_MS = 30 * 1000;
/** Предел записей; при переполнении вытесняется самая старая */
const CACHE_MAX_ENTRIES = 1000;
/** Запись кэша для запросов без ключа — проекта №1 */
const NO_KEY = '';

/** Проект, которому адресован запрос виджета, с тем, что нужно проверке Origin */
export interface WidgetProject extends ProjectOriginPolicy {
  id: number;
}

interface CacheEntry {
  project: WidgetProject;
  cachedAt: number;
}

const cache = new Map<string, CacheEntry>();

function cachedProject(cacheKey: string): WidgetProject | null {
  const entry = cache.get(cacheKey);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.cachedAt >= CACHE_TTL_MS) {
    cache.delete(cacheKey);
    return null;
  }
  return entry.project;
}

function remember(cacheKey: string, project: WidgetProject): void {
  // Map хранит порядок вставки: первая запись — самая старая
  cache.delete(cacheKey);
  cache.set(cacheKey, { project, cachedAt: Date.now() });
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
  const cached = cachedProject(cacheKey);
  if (cached) {
    return cached;
  }
  const project = await find();
  if (!project) {
    return null;
  }
  const loaded = await withDomains(project);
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

/** Сбросить кэш проектов (для тестов) */
export function clearWidgetProjectCache(): void {
  cache.clear();
}

/**
 * Проект запроса виджета и заголовки CORS для него. null — запросу отказано,
 * ответ уже отправлен: 404 WIDGET_KEY_UNKNOWN, 403 CORS_ERROR или 500.
 * Access-Control-Allow-Origin — всегда сам Origin запроса, не *.
 *
 * @param methods - значение Access-Control-Allow-Methods маршрута
 */
export async function openWidgetRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  methods: string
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
    await reply.status(404).send({
      success: false,
      error: { code: 'WIDGET_KEY_UNKNOWN', message: 'Unknown widget key' },
    });
    return null;
  }

  const origin = request.headers.origin;
  if (!isOriginAllowedForProject(origin, project)) {
    await reply.status(403).send({
      success: false,
      error: { code: 'CORS_ERROR', message: 'Origin not allowed' },
    });
    return null;
  }

  reply.header('Access-Control-Allow-Origin', origin);
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Allow-Methods', methods);
  reply.header('Access-Control-Allow-Headers', 'Content-Type');
  reply.header('Access-Control-Max-Age', '86400');
  return project;
}
