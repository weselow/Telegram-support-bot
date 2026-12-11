import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Порядок запуска и остановки: обработчики очередей работают только пока реестр ботов
 * полон. Иначе задача SLA или автозакрытия видит пустой стол поддержки и теряется.
 */

const calls: string[] = [];

function step(name: string): () => Promise<void> {
  return () => {
    calls.push(name);
    return Promise.resolve();
  };
}

vi.mock('../config/sentry.js', () => ({ captureError: vi.fn() }));

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

vi.mock('../bot/bot-registry.js', () => ({
  startBots: vi.fn(step('startBots')),
  setWebhooks: vi.fn(step('setWebhooks')),
  stopBots: vi.fn(step('stopBots')),
}));

vi.mock('../bot/service-bot.js', () => ({
  startServiceBot: vi.fn(step('startServiceBot')),
  setServiceWebhook: vi.fn(step('setServiceWebhook')),
  stopServiceBot: vi.fn(step('stopServiceBot')),
}));

vi.mock('../db/client.js', () => ({
  connectDatabase: vi.fn(step('connectDatabase')),
  disconnectDatabase: vi.fn(step('disconnectDatabase')),
}));

vi.mock('../jobs/index.js', () => ({
  startWorkers: vi.fn(() => {
    calls.push('startWorkers');
  }),
  stopWorkers: vi.fn(step('stopWorkers')),
  closeQueues: vi.fn(step('closeQueues')),
}));

vi.mock('../jobs/connection-watch.worker.js', () => ({
  startConnectionWatchWorker: vi.fn(() => { calls.push('startConnectionWatchWorker'); }),
  stopConnectionWatchWorker: vi.fn(step('stopConnectionWatchWorker')),
}));

vi.mock('../http/server.js', () => ({
  startHttpServer: vi.fn(step('startHttpServer')),
  stopHttpServer: vi.fn(step('stopHttpServer')),
}));

describe('index', () => {
  const handlers = new Map<string, () => void>();

  async function startApp(): Promise<void> {
    await import('../index.js');
    await vi.waitFor(() => {
      expect(calls).toContain('setServiceWebhook');
    });
  }

  beforeEach(() => {
    vi.resetModules();
    calls.length = 0;
    handlers.clear();
    vi.spyOn(process, 'on').mockImplementation(((event: string, handler: () => void) => {
      handlers.set(event, handler);
      return process;
    }) as typeof process.on);
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as typeof process.exit);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('main', () => {
    it('should start the service bot before the project bots', async () => {
      await startApp();

      expect(calls.indexOf('startServiceBot')).toBeLessThan(calls.indexOf('startBots'));
    });

    it('should start the job workers only after the project bots are started', async () => {
      await startApp();

      expect(calls.indexOf('startWorkers')).toBeGreaterThan(calls.indexOf('startBots'));
      expect(calls.indexOf('startConnectionWatchWorker')).toBeGreaterThan(calls.indexOf('startBots'));
    });
  });

  describe('shutdown', () => {
    it('should stop the job workers before the project bots are stopped', async () => {
      await startApp();
      calls.length = 0;

      handlers.get('SIGTERM')?.();
      await vi.waitFor(() => {
        expect(process.exit).toHaveBeenCalledWith(0);
      });

      expect(calls.indexOf('stopWorkers')).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf('stopWorkers')).toBeLessThan(calls.indexOf('stopBots'));
      expect(calls.indexOf('stopConnectionWatchWorker')).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf('stopConnectionWatchWorker')).toBeLessThan(calls.indexOf('stopBots'));
      expect(calls.indexOf('closeQueues')).toBeGreaterThan(calls.indexOf('stopBots'));
    });
  });
});
