import { Worker } from 'bullmq';
import { captureError } from '../config/sentry.js';
import { getRedisConnection } from '../config/redis.js';
import { telegramConnectionRepository } from '../db/repositories/telegram-connection.repository.js';
import {
  checkProjectConnection,
  resendAfterRestore,
  setConnectionStatus,
} from '../services/connection-watch.service.js';
import { logger } from '../utils/logger.js';
import { scheduleConnectionCheck, type ConnectionWatchJobData } from './queues.js';

let worker: Worker<ConnectionWatchJobData> | null = null;

/** Отказ одного проекта не мешает проверке остальных. */
async function checkLostConnection(projectId: number): Promise<void> {
  const started = Date.now();
  const context = { projectId, trace_id: `connection-check:${String(projectId)}` };
  try {
    const status = await checkProjectConnection(projectId);
    if (status !== 'GROUP_LOST') await setConnectionStatus(projectId, status, 'background_check');
  } catch (error) {
    logger.error(
      { ...context, duration_ms: Date.now() - started },
      'Не удалось проверить связь проекта'
    );
    captureError(error, { ...context, action: 'check_lost_connection' });
  }
}

export async function checkLostConnections(): Promise<void> {
  const connections = await telegramConnectionRepository.findStartable();
  for (const connection of connections) {
    if (connection.status === 'GROUP_LOST') await checkLostConnection(connection.projectId);
  }
}

async function processConnectionWatch(data: ConnectionWatchJobData): Promise<void> {
  const started = Date.now();
  const context = { trace_id: `connection-watch:${String(started)}` };
  logger.info(context, 'Начата фоновая проверка связи или повтор сообщений');
  if (typeof data.projectId === 'number') {
    await resendAfterRestore(data.projectId, new Date(data.brokenAt));
  } else {
    await checkLostConnections();
  }
  logger.info({ ...context, duration_ms: Date.now() - started }, 'Фоновая задача связи завершена');
}

function reportWorkerError(error: unknown, action: string, jobId?: string): void {
  const context = { action, jobId, trace_id: `connection-watch:${jobId ?? action}` };
  logger.error(context, 'Ошибка фонового процесса проверки связи');
  captureError(error, context);
}

export function startConnectionWatchWorker(): Worker<ConnectionWatchJobData> {
  if (worker) return worker;
  worker = new Worker<ConnectionWatchJobData>(
    'connection-watch',
    (job) => processConnectionWatch(job.data),
    { connection: getRedisConnection() }
  );
  worker.on('failed', (job, error) => {
    reportWorkerError(error, 'connection_watch_failed', job?.id);
  });
  worker.on('error', (error) => {
    reportWorkerError(error, 'connection_watch_error');
  });
  void scheduleConnectionCheck().catch((error: unknown) => {
    reportWorkerError(error, 'schedule_connection_check');
  });
  return worker;
}

export async function stopConnectionWatchWorker(): Promise<void> {
  if (!worker) return;
  await worker.close();
  worker = null;
}
