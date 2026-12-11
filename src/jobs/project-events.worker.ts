import { Worker } from 'bullmq';
import { captureError } from '../config/sentry.js';
import { getRedisConnection } from '../config/redis.js';
import { projectEventRepository } from '../db/repositories/project-event.repository.js';
import { logger } from '../utils/logger.js';
import { scheduleProjectEventsCleanup } from './queues.js';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let worker: Worker | null = null;

export async function cleanupProjectEvents(now = new Date()): Promise<number> {
  return projectEventRepository.deleteOlderThan(new Date(now.getTime() - RETENTION_MS));
}

export function startProjectEventsWorker(): Worker {
  if (worker) return worker;
  worker = new Worker('project-events', async () => {
    const startedAt = Date.now();
    logger.info('Project events cleanup started');
    const deleted = await cleanupProjectEvents();
    logger.info({ deleted, duration_ms: Date.now() - startedAt }, 'Project events cleanup completed');
  }, { connection: getRedisConnection() });
  worker.on('failed', (job, error) => {
    logger.error({ error, jobId: job?.id }, 'Project events cleanup failed');
    captureError(error, { action: 'project_events_cleanup', jobId: job?.id });
  });
  worker.on('error', (error) => {
    logger.error({ error }, 'Project events worker error');
    captureError(error, { action: 'project_events_worker_error' });
  });
  void scheduleProjectEventsCleanup().catch((error: unknown) => {
    logger.error({ error }, 'Could not schedule project events cleanup');
    captureError(error, { action: 'schedule_project_events_cleanup' });
  });
  return worker;
}

export async function stopProjectEventsWorker(): Promise<void> {
  if (!worker) return;
  await worker.close();
  worker = null;
}
