import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import websocket from '@fastify/websocket';
import { userRepository } from '../../db/repositories/user.repository.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import {
  addConnection,
  cleanupInactiveConnections,
  getAllConnections,
  removeConnection,
  sendToSession,
} from './connection-manager.js';
import { handleWebSocketMessage } from './handler.js';
import { getVisitorText } from '../../services/visitor-texts.service.js';
import { getWidgetGreeting } from '../../services/widget-settings.service.js';
import { logger } from '../../utils/logger.js';
import { isOriginAllowedForProject, isOriginCheckEnabled } from '../../utils/cors.js';
import { captureError } from '../../config/sentry.js';
import { recordProjectEvent } from '../../services/project-event.service.js';
import { SESSION_OF_OTHER_PROJECT } from '../../constants/errors.js';
import { resolveWidgetProject, type WidgetProject } from '../utils/widget-project.js';
import {
  isValidSessionId,
  parseSessionIdFromCookie,
  sessionCookieNameFor,
} from '../utils/session.js';

const PING_INTERVAL = 30000; // 30 seconds
const CLEANUP_INTERVAL = 60000; // 1 minute
// Сколько кадров держать до проверки сессии. Окно — два запроса к базе,
// за это время добросовестный клиент шлёт единицы кадров; ограничение
// защищает от роста памяти, если кадры польются потоком.
const PENDING_FRAMES_LIMIT = 50;

/** Коды закрытия сокета при отказе */
const CLOSE_SESSION_NOT_FOUND = 4001;
const CLOSE_ORIGIN_NOT_ALLOWED = 4003;
const CLOSE_KEY_UNKNOWN = 4004;
const CLOSE_SESSION_PROJECT_MISMATCH = 4005;
const CLOSE_INTERNAL_ERROR = 1011;

interface SessionInfo {
  sessionId: string;
  userId: string;
}

/** Сессия соединения; известна после проверки проекта — cookie у каждого проекта своя */
interface SocketSession {
  sessionId: string | null;
}

interface FrameQueue {
  /** Принять кадр: обработать сразу либо отложить до готовности сессии. */
  push: (raw: string) => void;
  /** Сессия проверена — обработать накопленное и всё последующее. */
  open: (session: SessionInfo) => void;
  /** Соединение закрыто или отклонено — накопленное выбросить. */
  clear: () => void;
}

function decodeFrame(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/**
 * Очередь кадров сокета.
 *
 * Подписка на события сокета выполняется до запросов к базе: с точки зрения
 * клиента соединение уже открыто, а библиотека ws выбрасывает событие message
 * независимо от наличия слушателей — кадр, пришедший раньше подписки, пропал бы
 * молча. Пока сессия не проверена, кадры копятся здесь; после проверки
 * обрабатываются строго по одному, в порядке поступления.
 */
function createFrameQueue(socket: WebSocket): FrameQueue {
  const frames: string[] = [];
  let session: SessionInfo | null = null;
  let draining = false;

  async function runFrame(raw: string, ready: SessionInfo): Promise<void> {
    try {
      await handleWebSocketMessage(socket, raw, ready);
    } catch (error) {
      logger.error({ error, sessionId: ready.sessionId }, 'Error handling WebSocket message');
    }
  }

  async function drain(): Promise<void> {
    if (draining || !session) return;
    draining = true;
    const ready = session;
    try {
      let raw = frames.shift();
      while (raw !== undefined) {
        await runFrame(raw, ready);
        raw = frames.shift();
      }
    } finally {
      draining = false;
    }
  }

  return {
    push(raw: string): void {
      if (!session && frames.length >= PENDING_FRAMES_LIMIT) {
        logger.warn({ limit: PENDING_FRAMES_LIMIT }, 'WebSocket frame dropped: buffer is full');
        return;
      }
      frames.push(raw);
      void drain();
    },
    open(ready: SessionInfo): void {
      session = ready;
      void drain();
    },
    clear(): void {
      frames.length = 0;
    },
  };
}

function isOriginRejected(request: FastifyRequest, project: WidgetProject): boolean {
  if (!isOriginCheckEnabled(project)) return false;

  const origin = request.headers.origin;
  if (isOriginAllowedForProject(origin, project)) return false;

  logger.warn(
    { projectId: project.id, origin },
    'WebSocket connection rejected: origin not allowed'
  );
  return true;
}

/**
 * Проект соединения по ключу из адреса и проверка Origin. null — сокет уже
 * закрыт: ключ неизвестен (4004), Origin чужой (4003) или сбой базы (1011).
 */
async function admitProject(
  socket: WebSocket,
  request: FastifyRequest
): Promise<WidgetProject | null> {
  let project: WidgetProject | null;
  try {
    project = await resolveWidgetProject(request);
  } catch (error) {
    logger.error({ error }, 'Failed to resolve widget project for WebSocket');
    captureError(error, { action: 'resolveWidgetProject' });
    socket.close(CLOSE_INTERNAL_ERROR, 'Internal error');
    return null;
  }

  if (!project) {
    socket.close(CLOSE_KEY_UNKNOWN, 'Unknown widget key');
    return null;
  }
  if (isOriginRejected(request, project)) {
    await recordProjectEvent(project.id, { kind: 'WIDGET', code: 'WIDGET_FOREIGN_ORIGIN', severity: 'WARNING' });
    socket.close(CLOSE_ORIGIN_NOT_ALLOWED, 'Origin not allowed');
    return null;
  }
  return project;
}

function resolveSessionId(request: FastifyRequest, project: WidgetProject): string | null {
  const cookieSessionId = parseSessionIdFromCookie(
    request.headers.cookie,
    sessionCookieNameFor(project.id)
  );
  const querySessionId = (request.query as { session?: string }).session;
  return cookieSessionId ?? (isValidSessionId(querySessionId) ? querySessionId : null);
}

function subscribe(socket: WebSocket, queue: FrameQueue, session: SocketSession): void {
  socket.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
    queue.push(decodeFrame(data));
  });

  // Свой сокет передаётся явно: к моменту закрытия за тем же идентификатором
  // сессии может уже стоять другое, живое соединение — трогать его нельзя
  socket.on('close', (code: number, reason: Buffer) => {
    const { sessionId } = session;
    queue.clear();
    if (sessionId) removeConnection(sessionId, socket);
    logger.info({ sessionId, code, reason: reason.toString() }, 'WebSocket client disconnected');
  });

  socket.on('error', (error: Error) => {
    const { sessionId } = session;
    queue.clear();
    logger.error({ error, sessionId }, 'WebSocket error');
    if (sessionId) removeConnection(sessionId, socket);
  });
}

/** Приветствие нового посетителя: текст — из текстов проекта посетителя */
async function sendWelcomeMessage(
  sessionId: string,
  userId: string,
  projectId: number
): Promise<void> {
  // Приветствие из настроек виджета — единственное приветствие чата и старший слой
  // текста webOnboarding.welcome: подстановки те же, пусто или пробелы — не задано
  const greeting = await getWidgetGreeting(projectId);
  const text = await getVisitorText(projectId, 'webOnboarding.welcome', {}, greeting);
  const welcomeMessage = await messageRepository.createWebMessage({
    userId,
    topicMessageId: undefined,
    direction: 'SUPPORT_TO_USER',
    channel: 'WEB',
    text,
  });

  sendToSession(sessionId, 'message', {
    id: welcomeMessage.id,
    text,
    from: 'support',
    channel: 'web',
    timestamp: welcomeMessage.createdAt.toISOString(),
  });

  logger.info({ sessionId, userId }, 'Web welcome message sent to new user');
}

export async function registerWebSocket(fastify: FastifyInstance): Promise<void> {
  await fastify.register(websocket, {
    options: {
      maxPayload: 65536, // 64KB max message size
    },
  });

  // Start ping/cleanup intervals
  const pingInterval = setInterval(() => {
    const timestamp = Date.now();
    for (const conn of getAllConnections()) {
      sendToSession(conn.sessionId, 'ping', { timestamp });
    }
  }, PING_INTERVAL);

  const cleanupInterval = setInterval(() => {
    cleanupInactiveConnections(5 * 60 * 1000); // 5 minutes inactive
  }, CLEANUP_INTERVAL);

  fastify.addHook('onClose', () => {
    clearInterval(pingInterval);
    clearInterval(cleanupInterval);
  });

  fastify.get('/ws/chat', { websocket: true }, async (socket, request) => {
    // Подписки — до первого обращения к базе (проект ключа тоже ищется в ней),
    // иначе ранние кадры теряются. До проверок кадры только копятся.
    const queue = createFrameQueue(socket);
    const session: SocketSession = { sessionId: null };
    subscribe(socket, queue, session);

    const project = await admitProject(socket, request);
    if (!project) {
      return;
    }

    const sessionId = resolveSessionId(request, project);
    session.sessionId = sessionId;

    if (!sessionId) {
      socket.close(CLOSE_SESSION_NOT_FOUND, 'Session not found');
      return;
    }

    const user = await userRepository.findByWebSessionId(sessionId);
    if (!user) {
      queue.clear();
      socket.close(CLOSE_SESSION_NOT_FOUND, 'Session not found');
      return;
    }

    // Сессию одного сайта нельзя продолжить ключом другого
    if (user.projectId !== project.id) {
      queue.clear();
      logger.info(
        { sessionId, projectId: project.id, sessionProjectId: user.projectId },
        'WebSocket session of another project refused'
      );
      socket.close(CLOSE_SESSION_PROJECT_MISMATCH, SESSION_OF_OTHER_PROJECT);
      return;
    }

    addConnection(sessionId, user.id, socket);

    const history = await messageRepository.getHistory(user.id, { limit: 1 });

    sendToSession(sessionId, 'connected', {
      sessionId,
      ticketStatus: user.status,
      unreadCount: 0,
    });

    // Приветствие — только новым пользователям, у которых ещё нет переписки
    if (history.length === 0) {
      await sendWelcomeMessage(sessionId, user.id, user.projectId);
    }

    logger.info({ sessionId, userId: user.id }, 'WebSocket client connected');

    queue.open({ sessionId, userId: user.id });
  });
}
