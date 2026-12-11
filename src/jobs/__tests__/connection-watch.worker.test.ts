import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkLostConnections,
  startConnectionWatchWorker,
  stopConnectionWatchWorker,
} from '../connection-watch.worker.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import {
  checkProjectConnection,
  resendAfterRestore,
  setConnectionStatus,
} from '../../services/connection-watch.service.js';
import { scheduleConnectionCheck } from '../queues.js';
import { captureError } from '../../config/sentry.js';
import type { ConnectionWatchJobData } from '../queues.js';

const { processor, close, on } = vi.hoisted(() => ({
  processor: {
    run: undefined as undefined | ((job: { data: ConnectionWatchJobData }) => Promise<void>),
  },
  close: vi.fn(),
  on: vi.fn(),
}));
vi.mock('bullmq', () => ({
  Worker: class {
    on = on;
    close = close;
    constructor(_name: string, handler: NonNullable<typeof processor.run>) {
      processor.run = handler;
    }
  },
}));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findStartable: vi.fn() },
}));
vi.mock('../../services/connection-watch.service.js', () => ({
  checkProjectConnection: vi.fn(),
  setConnectionStatus: vi.fn(),
  resendAfterRestore: vi.fn(),
}));
vi.mock('../queues.js', () => ({ scheduleConnectionCheck: vi.fn() }));
vi.mock('../../config/redis.js', () => ({ getRedisConnection: vi.fn() }));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

describe('connection-watch.worker', () => {
  beforeEach(async () => {
    await stopConnectionWatchWorker();
    vi.resetAllMocks();
    vi.mocked(scheduleConnectionCheck).mockResolvedValue(undefined);
    vi.mocked(telegramConnectionRepository.findStartable).mockResolvedValue([
      { projectId: 1, status: 'ACTIVE' },
      { projectId: 2, status: 'GROUP_LOST' },
      { projectId: 3, status: 'GROUP_LOST' },
    ] as never);
    vi.mocked(checkProjectConnection).mockResolvedValue('ACTIVE' as never);
  });

  it('should check only GROUP_LOST connections and restore them', async () => {
    vi.mocked(checkProjectConnection)
      .mockResolvedValueOnce('ACTIVE' as never)
      .mockResolvedValueOnce('GROUP_LOST' as never);
    await checkLostConnections();
    expect(vi.mocked(checkProjectConnection).mock.calls).toEqual([[2], [3]]);
    expect(setConnectionStatus).toHaveBeenCalledExactlyOnceWith(2, 'ACTIVE', 'background_check');
  });

  it('should continue checking after a missing project or stopped bot', async () => {
    vi.mocked(checkProjectConnection).mockRejectedValueOnce(new Error('Бот проекта не запущен'));
    await checkLostConnections();
    expect(setConnectionStatus).toHaveBeenCalledExactlyOnceWith(3, 'ACTIVE', 'background_check');
    expect(captureError).toHaveBeenCalled();
  });

  it('should record a revoked token without restoring the group', async () => {
    vi.mocked(checkProjectConnection).mockResolvedValue('TOKEN_REVOKED' as never);
    await checkLostConnections();
    expect(setConnectionStatus).toHaveBeenCalledWith(2, 'TOKEN_REVOKED', 'background_check');
  });

  it('should start once, schedule polling and route persisted resend jobs', async () => {
    const first = startConnectionWatchWorker();
    expect(startConnectionWatchWorker()).toBe(first);
    expect(scheduleConnectionCheck).toHaveBeenCalledTimes(1);
    await processor.run?.({ data: { projectId: 7, brokenAt: '2026-12-11T10:00:00.000Z' } });
    expect(resendAfterRestore).toHaveBeenCalledWith(7, new Date('2026-12-11T10:00:00Z'));
    await processor.run?.({ data: {} });
    expect(checkProjectConnection).toHaveBeenCalledTimes(2);
    await stopConnectionWatchWorker();
    expect(close).toHaveBeenCalledTimes(1);
    await stopConnectionWatchWorker();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
