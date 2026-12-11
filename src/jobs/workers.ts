import { startSlaWorker, stopSlaWorker } from './sla.worker.js';
import { startAutocloseWorker, stopAutocloseWorker } from './autoclose.worker.js';
import { logger } from '../utils/logger.js';
import { startProjectEventsWorker, stopProjectEventsWorker } from './project-events.worker.js';

export function startWorkers(): void {
  startSlaWorker();
  startAutocloseWorker();
  startProjectEventsWorker();
  logger.info('All workers started');
}

export async function stopWorkers(): Promise<void> {
  await Promise.all([
    stopSlaWorker(),
    stopAutocloseWorker(),
    stopProjectEventsWorker(),
  ]);
  logger.info('All workers stopped');
}
