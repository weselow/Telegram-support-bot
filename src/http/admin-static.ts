import { existsSync } from 'fs';
import { stat } from 'fs/promises';
import { join, resolve, sep } from 'path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { logger } from '../utils/logger.js';

/**
 * Раздача кабинета (admin/, собранного Vite) по адресу /admin/.
 * Файл есть — отдаётся он; любой другой адрес внутри /admin/ получает
 * index.html, и путь разбирает уже само приложение. Файлы из assets/ с хешем
 * в имени хранятся браузером год, index.html — проверяется при каждом заходе,
 * чтобы новая выкатка подхватывалась сразу.
 */

export const ADMIN_PREFIX = '/admin';
const ASSETS_DIR = 'assets/';
const INDEX_FILE = 'index.html';

const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
const CACHE_REVALIDATE = 'no-cache';

/**
 * Заголовки страниц кабинета. Скрипты и стили — только свои файлы, без
 * встроенных скриптов; страницу нельзя открыть во фрейме чужого сайта.
 */
const ADMIN_PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

export interface AdminStaticOptions {
  /** Каталог собранного кабинета (в образе — public/admin) */
  root: string;
}

/** Относительный путь существующего файла внутри root; null — файла нет или путь уводит наружу */
async function findFile(root: string, relativePath: string): Promise<string | null> {
  if (relativePath === '') {
    return null;
  }
  const absolute = resolve(root, relativePath);
  if (!absolute.startsWith(root + sep)) {
    return null;
  }
  try {
    const info = await stat(absolute);
    return info.isFile() ? absolute.slice(root.length + 1).split(sep).join('/') : null;
  } catch {
    // Нет такого файла — это обычный адрес страницы приложения
    return null;
  }
}

function serveAdminPath(root: string) {
  return async function handler(
    request: FastifyRequest<{ Params: { '*': string } }>,
    reply: FastifyReply
  ) {
    const relativePath = request.params['*'];
    const file = await findFile(root, relativePath);
    if (file !== null && file !== INDEX_FILE) {
      const cache = file.startsWith(ASSETS_DIR) ? CACHE_IMMUTABLE : CACHE_REVALIDATE;
      return reply.header('cache-control', cache).sendFile(file, { cacheControl: false });
    }
    if (relativePath.startsWith(ASSETS_DIR)) {
      // Старый хеш после выкатки: отдать index.html вместо скрипта — значит сломать страницу
      reply.callNotFound();
      return reply;
    }
    return reply
      .header('cache-control', CACHE_REVALIDATE)
      .sendFile(INDEX_FILE, { cacheControl: false });
  };
}

export async function adminStaticRoutes(
  fastify: FastifyInstance,
  options: AdminStaticOptions
): Promise<void> {
  const root = resolve(options.root);
  if (!existsSync(join(root, INDEX_FILE))) {
    logger.warn({ root }, 'Admin panel build not found, /admin/ will answer 404');
  }
  await fastify.register(fastifyStatic, { root, serve: false });

  fastify.addHook('onRequest', async (_request, reply) => {
    void reply.headers(ADMIN_PAGE_HEADERS);
  });
  fastify.get(ADMIN_PREFIX, async (_request, reply) => reply.redirect(`${ADMIN_PREFIX}/`, 301));
  fastify.get(`${ADMIN_PREFIX}/*`, serveAdminPath(root));
}
