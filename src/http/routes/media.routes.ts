import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Api } from 'grammy';
import { getProjectBot } from '../../bot/bot-registry.js';
import { captureError } from '../../config/sentry.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { logger } from '../../utils/logger.js';
import { verifyMediaUrl } from '../../utils/media-url.js';
import { getAdminProject } from '../utils/admin-project.js';

/**
 * Вложения переписки: файл лежит в Telegram, в базе только его file_id, отдаёт
 * его сервер через бота проекта (токен бота наружу не уходит). Файл получает
 * только тот, чьё обращение его содержит:
 * - посетитель — GET /api/media/:fileId?p=&e=&s= — подписанный адрес, который
 *   сервер выдал ему в истории или в веб-сокете (src/utils/media-url.ts); cookie
 *   не нужна, поэтому файл открывается и в новой вкладке, и без сторонних cookie;
 * - владелец проекта — GET /api/admin/projects/:projectId/media/:fileId с
 *   сессией админки (её cookie живёт только на /api/admin, поэтому отдельный адрес).
 * Неверная подпись, истёкший срок, чужой файл и несуществующий файл — один ответ 404.
 */

/** file_id Telegram: буквы, цифры, «-» и «_» */
const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,255}$/;
/** Общий предел на getFile и скачивание файла у Telegram */
const TELEGRAM_FETCH_TIMEOUT_MS = 30_000;
/** Посетителю: кэш только в его браузере, не в общих прокси */
const VISITOR_CACHE_CONTROL = 'private, max-age=86400';
const ADMIN_MEDIA_PATH = '/api/admin/projects/:projectId/media/:fileId';

/**
 * Сигнал в типах grammy описан старой библиотекой abort-controller; встроенный
 * сигнал Node подходит ему по делу, но не по типу (как в bot/telegram-calls.ts).
 */
type ApiSignal = Parameters<Api['getFile']>[1];

interface MediaParams {
  fileId: string;
}

interface MediaQuery {
  p?: unknown;
  e?: unknown;
  s?: unknown;
}

function sendError(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.status(status).send({ success: false, error: { code, message } });
}

/** Нет файла, он чужой или подпись неверна — ответ один: не выдаём, что файл есть */
function sendFileNotFound(reply: FastifyReply) {
  return sendError(reply, 404, 'FILE_NOT_FOUND', 'File not found');
}

/** Файл, скачанный у Telegram, или отказ: статус и код ответа */
type FetchedFile =
  | { ok: true; filePath: string; body: Buffer }
  | { ok: false; status: number; code: string; message: string };

const FILE_NOT_FOUND: FetchedFile = {
  ok: false,
  status: 404,
  code: 'FILE_NOT_FOUND',
  message: 'File not found',
};

/** Скачать файл у Telegram ботом проекта */
async function fetchTelegramFile(projectId: number, fileId: string): Promise<FetchedFile> {
  const bot = getProjectBot(projectId);
  if (!bot) {
    logger.warn({ projectId, fileId }, 'Media unavailable: project bot is not running');
    return {
      ok: false,
      status: 503,
      code: 'BOT_UNAVAILABLE',
      message: 'File is temporarily unavailable',
    };
  }
  const signal = AbortSignal.timeout(TELEGRAM_FETCH_TIMEOUT_MS);
  const file = await bot.api.getFile(fileId, signal as unknown as ApiSignal);
  if (!file.file_path) {
    return FILE_NOT_FOUND;
  }
  const response = await fetch(`https://api.telegram.org/file/bot${bot.token}/${file.file_path}`, {
    signal,
  });
  if (!response.ok) {
    logger.warn(
      { projectId, fileId, status: response.status },
      'Failed to fetch file from Telegram'
    );
    return { ok: false, status: 502, code: 'TELEGRAM_ERROR', message: 'Failed to fetch file' };
  }
  return { ok: true, filePath: file.file_path, body: Buffer.from(await response.arrayBuffer()) };
}

/** Отдать файл, доступ к которому уже проверен */
async function proxyTelegramFile(
  reply: FastifyReply,
  projectId: number,
  fileId: string,
  cacheControl: string | null
): Promise<FastifyReply> {
  const startedAt = Date.now();
  try {
    const file = await fetchTelegramFile(projectId, fileId);
    if (!file.ok) {
      return await sendError(reply, file.status, file.code, file.message);
    }
    logger.info(
      { projectId, fileId, bytes: file.body.length, duration_ms: Date.now() - startedAt },
      'Media file served'
    );
    reply.header('Content-Type', getContentType(file.filePath));
    if (cacheControl !== null) {
      reply.header('Cache-Control', cacheControl);
    }
    return await reply.send(file.body);
  } catch (error) {
    logger.error(
      { error, projectId, fileId, duration_ms: Date.now() - startedAt },
      'Error proxying media file'
    );
    captureError(error, { action: 'proxyMediaFile', projectId, fileId });
    return await sendError(reply, 500, 'INTERNAL_ERROR', 'Internal server error');
  }
}

async function sendVisitorMedia(
  request: FastifyRequest<{ Params: MediaParams; Querystring: MediaQuery }>,
  reply: FastifyReply
): Promise<FastifyReply> {
  const { fileId } = request.params;
  if (!FILE_ID_PATTERN.test(fileId)) {
    return sendError(reply, 400, 'INVALID_FILE_ID', 'Invalid file ID');
  }
  const { p, e, s } = request.query;
  const projectId = verifyMediaUrl({ fileId, projectId: p, expires: e, signature: s });
  if (projectId === null) {
    logger.info({ fileId }, 'Media refused: bad or expired signature');
    return sendFileNotFound(reply);
  }
  let owned: unknown;
  try {
    owned = await messageRepository.findByMediaFileIdForVisitor(fileId, projectId);
  } catch (error) {
    logger.error({ error, projectId, fileId }, 'Could not check media access');
    captureError(error, { action: 'checkMediaAccess', projectId, fileId });
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Internal server error');
  }
  if (!owned) {
    logger.info({ projectId, fileId }, 'Media refused: not a visitor file of the project');
    return sendFileNotFound(reply);
  }
  return proxyTelegramFile(reply, projectId, fileId, VISITOR_CACHE_CONTROL);
}

async function sendAdminMedia(
  request: FastifyRequest<{ Params: MediaParams }>,
  reply: FastifyReply
): Promise<FastifyReply> {
  const project = getAdminProject(request);
  const { fileId } = request.params;
  if (!FILE_ID_PATTERN.test(fileId)) {
    return sendError(reply, 400, 'INVALID_FILE_ID', 'Invalid file ID');
  }
  let owned: unknown;
  try {
    owned = await messageRepository.findByMediaFileIdInProject(fileId, project.id);
  } catch (error) {
    logger.error({ error, projectId: project.id, fileId }, 'Could not check media access');
    captureError(error, { action: 'checkMediaAccess', projectId: project.id, fileId });
    return sendError(reply, 500, 'INTERNAL_ERROR', 'Internal server error');
  }
  if (!owned) {
    logger.info(
      { projectId: project.id, fileId },
      'Admin media refused: not a file of the project'
    );
    return sendFileNotFound(reply);
  }
  // Cache-Control: no-store ставит общий хук админки
  return proxyTelegramFile(reply, project.id, fileId, null);
}

/** Вложения для посетителя виджета */
export function mediaRoutes(fastify: FastifyInstance): void {
  fastify.get<{ Params: MediaParams; Querystring: MediaQuery }>(
    '/api/media/:fileId',
    sendVisitorMedia
  );
}

/**
 * Вложения для владельца проекта. Регистрируется в области проекта админки:
 * за requireAdminSession и requireAdminProject (src/http/routes/admin/projects.ts).
 */
export function adminMediaRoute(scope: FastifyInstance): void {
  scope.get<{ Params: MediaParams }>(ADMIN_MEDIA_PATH, sendAdminMedia);
}

function getContentType(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase();

  const mimeTypes: Record<string, string> = {
    // Images
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    // Audio
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    // Video
    mp4: 'video/mp4',
    // Documents
    pdf: 'application/pdf',
  };

  return mimeTypes[ext ?? ''] ?? 'application/octet-stream';
}
