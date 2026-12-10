import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { healthRoute } from './routes/health.js';
import { askSupportRoute } from './routes/ask-support.js';
import { chatRoutes } from './routes/chat.js';
import { mediaRoutes } from './routes/media.routes.js';
import { widgetErrorsRoutes } from './routes/widget-errors.js';
import { telegramWebhookRoute } from './routes/telegram-webhook.js';
import { adminRoutes } from './routes/admin/index.js';
import { adminStaticRoutes } from './admin-static.js';
import { httpServerOptions } from './server-options.js';
import { securityHeadersHook } from './middleware/security-headers.js';
import { registerWebSocket } from './ws/websocket.js';
import { warnAboutOriginConfig } from '../utils/cors.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let server: FastifyInstance | null = null;

export async function startHttpServer(): Promise<FastifyInstance> {
  // Origin config is only used by HTTP and WebSocket, so it is checked here, once per start
  warnAboutOriginConfig();

  server = Fastify(httpServerOptions());

  // Security headers on every response (proxy-independent)
  server.addHook('onRequest', securityHeadersHook);

  // Serve chat widget static files
  await server.register(fastifyStatic, {
    root: join(__dirname, '../../public/chat-widget'),
    prefix: '/chat-widget/',
    decorateReply: false,
    cacheControl: true,
    maxAge: 86400000, // 1 day in ms
  });

  // Кабинет (admin/, собранный Vite): /admin/ и переходы внутри приложения
  await server.register(adminStaticRoutes, { root: join(__dirname, '../../public/admin') });

  // Register routes
  await server.register(healthRoute);
  await server.register(askSupportRoute);
  await server.register(chatRoutes);
  await server.register(mediaRoutes);
  await server.register(widgetErrorsRoutes);
  await server.register(telegramWebhookRoute);
  await server.register(adminRoutes);

  // Register WebSocket
  await registerWebSocket(server);

  const port = parseInt(env.HTTP_PORT, 10);

  await server.listen({ port, host: '0.0.0.0' });
  logger.info({ port }, 'HTTP server started');

  return server;
}

export async function stopHttpServer(): Promise<void> {
  if (server) {
    await server.close();
    server = null;
    logger.info('HTTP server stopped');
  }
}
