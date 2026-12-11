import './config/sentry.js';
import { logger } from './utils/logger.js';
import { setWebhooks, startBots, stopBots } from './bot/bot-registry.js';
import { setServiceWebhook, startServiceBot, stopServiceBot } from './bot/service-bot.js';
import { connectDatabase, disconnectDatabase } from './db/client.js';
import { closeQueues, startWorkers, stopWorkers } from './jobs/index.js';
import { startHttpServer, stopHttpServer } from './http/server.js';
import { captureError } from './config/sentry.js';
import {
  startConnectionWatchWorker,
  stopConnectionWatchWorker,
} from './jobs/connection-watch.worker.js';

async function main(): Promise<void> {
  logger.info('Telegram Support Bot starting...');

  await connectDatabase();
  logger.info('Database connected');

  // Реестр ботов — до HTTP: первое же обновление по webhook должно найти своего
  // бота; webhook — после: Telegram сразу шлёт накопленное, и отказ отложил бы его
  // Служебный бот — раньше ботов проектов: он нужен, чтобы уведомить владельца
  // об отзыве токена, замеченном при их запуске
  await startServiceBot();
  await startBots();

  // Очереди — после реестра ботов: задача, чей срок истёк, пока приложение стояло,
  // берётся сразу и должна найти стол поддержки своего проекта
  startWorkers();
  startConnectionWatchWorker();
  logger.info('Job workers started');

  await startHttpServer();

  await setWebhooks();
  await setServiceWebhook();
}

async function shutdown(): Promise<void> {
  logger.info('Shutting down gracefully...');

  try {
    // Сначала перестать принимать обновления, потом дать ботам доработать принятые
    await stopHttpServer();
    // Обработчики очередей — до ботов: задача, взятая в работу, доделывается, пока реестр полон
    await stopWorkers();
    await stopConnectionWatchWorker();
    await stopBots();
    await stopServiceBot();
    // Очереди — после ботов: доработка принятых обновлений может ставить таймеры SLA
    await closeQueues();
    await disconnectDatabase();
    logger.info('Graceful shutdown complete');
    process.exit(0);
  } catch (error) {
    captureError(error, { action: 'shutdown' });
    logger.error({ error }, 'Error during shutdown');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

main().catch((error: unknown) => {
  captureError(error, { action: 'startup' });
  logger.error({ error }, 'Failed to start bot');
  process.exit(1);
});
