import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resendAfterRestore, setConnectionStatus } from '../connection-watch.service.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { getSupportDesk } from '../../bot/bot-registry.js';
import { resendMessage } from '../resend.service.js';
import { scheduleConnectionResend } from '../../jobs/queues.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';

const { redis, savedBoundaries } = vi.hoisted(() => ({
  redis: { get: vi.fn(), set: vi.fn(), del: vi.fn(), disconnect: vi.fn(), on: vi.fn() },
  savedBoundaries: new Map<string, string>(),
}));
vi.mock('ioredis', () => ({
  Redis: class {
    get = redis.get;
    set = redis.set;
    del = redis.del;
    disconnect = redis.disconnect;
    on = redis.on;
  },
}));
vi.mock('../../config/redis.js', () => ({
  getRedisConnection: () => ({ host: 'localhost', port: 6379 }),
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: { findResendCandidates: vi.fn() },
}));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findByProjectId: vi.fn(), changeStatus: vi.fn() },
}));
vi.mock('../../bot/bot-registry.js', () => ({ getSupportDesk: vi.fn() }));
vi.mock('../resend.service.js', () => ({ resendMessage: vi.fn() }));
vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));
vi.mock('../../jobs/queues.js', () => ({
  scheduleConnectionResend: vi.fn(),
  CONNECTION_CHECK_INTERVAL_MS: 300_000,
}));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../config/env.js', () => ({ env: {} }));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));

const brokenAt = new Date('2026-12-11T10:00:00Z');
const now = new Date('2026-12-11T12:00:00Z');

describe('connection-watch.service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    savedBoundaries.clear();
    redis.get.mockImplementation(async (key: string) => savedBoundaries.get(key) ?? null);
    redis.set.mockImplementation(async (key: string, value: string) => {
      savedBoundaries.set(key, value);
      return 'OK';
    });
    redis.del.mockImplementation(async (key: string) => Number(savedBoundaries.delete(key)));
    vi.mocked(telegramConnectionRepository.changeStatus).mockResolvedValue(true);
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'ACTIVE',
    } as never);
    vi.mocked(getSupportDesk).mockReturnValue({ projectId: 7 } as never);
    vi.mocked(messageRepository.findResendCandidates).mockResolvedValue([
      { id: 'old' },
      { id: 'new' },
    ] as never);
    vi.mocked(resendMessage).mockResolvedValue({ status: 'delivered', record: {} } as never);
  });

  it('should resend candidates one by one from oldest to newest', async () => {
    let finishFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    vi.mocked(resendMessage).mockImplementationOnce(async () => {
      await first;
      return { status: 'delivered', record: {} } as never;
    });
    const sending = resendAfterRestore(7, brokenAt, now);
    await vi.waitFor(() => expect(resendMessage).toHaveBeenCalledTimes(1));
    finishFirst();
    await sending;
    expect(messageRepository.findResendCandidates).toHaveBeenCalledWith(7, brokenAt, now);
    expect(vi.mocked(resendMessage).mock.calls).toEqual([
      [7, 'old'],
      [7, 'new'],
    ]);
    expect(vi.mocked(resendMessage).mock.invocationCallOrder[1]).toBeGreaterThan(
      vi.mocked(resendMessage).mock.invocationCallOrder[0]!
    );
    expect(redis.del).toHaveBeenCalledExactlyOnceWith('connection:resend-from:7');
  });

  it('should stop resending when the group is lost again', async () => {
    vi.mocked(resendMessage).mockImplementationOnce(() => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        status: 'GROUP_LOST',
      } as never);
      return Promise.resolve({
        status: 'failed',
        record: { deliveryError: 'TOPIC: Forbidden' },
      } as never);
    });
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('should stop on 429 and defer remaining messages until the next check', async () => {
    vi.mocked(resendMessage).mockResolvedValueOnce({
      status: 'failed',
      record: { deliveryError: 'TOPIC: Too Many Requests: retry after 900' },
    } as never);
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).toHaveBeenCalledTimes(1);
    expect(scheduleConnectionResend).toHaveBeenCalledWith(7, brokenAt, 900_000);
    expect(redis.del).not.toHaveBeenCalled();
  });

  it.each(['skipped', 'failed'] as const)('should continue past a %s message', async (status) => {
    vi.mocked(resendMessage).mockResolvedValueOnce(
      status === 'skipped'
        ? { status, reason: 'not_failed' }
        : ({ status, record: { deliveryError: 'TOPIC: no_topic' } } as never)
    );
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).toHaveBeenCalledTimes(2);
  });

  it('should defer 429 for at least five minutes without a longer retry after', async () => {
    vi.mocked(resendMessage).mockResolvedValueOnce({
      status: 'failed',
      record: { deliveryError: 'TOPIC: Too Many Requests: retry after 15' },
    } as never);
    await resendAfterRestore(7, brokenAt, now);
    expect(scheduleConnectionResend).toHaveBeenCalledWith(7, brokenAt, 300_000);
  });

  it('should retain T1 after a second outage interrupts the resend', async () => {
    const secondBreak = new Date('2026-12-11T11:00:00Z');
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'GROUP_LOST',
      statusChangedAt: brokenAt,
    } as never);
    await setConnectionStatus(7, 'ACTIVE', 'background_check');
    expect(redis.set).toHaveBeenCalledWith(
      'connection:resend-from:7',
      brokenAt.toISOString(),
      'EX',
      86400
    );
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'ACTIVE',
    } as never);
    vi.mocked(resendMessage).mockImplementationOnce(async () => {
      await setConnectionStatus(7, 'GROUP_LOST', 'telegram_failure');
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        status: 'GROUP_LOST',
        statusChangedAt: secondBreak,
      } as never);
      return { status: 'failed', record: { deliveryError: 'TOPIC: Forbidden' } } as never;
    });

    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
    await setConnectionStatus(7, 'ACTIVE', 'background_check');
    const restoredBreak = vi.mocked(scheduleConnectionResend).mock.lastCall?.[1];
    expect(restoredBreak).toEqual(brokenAt);
    expect(redis.set).toHaveBeenCalledTimes(2);

    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'ACTIVE',
    } as never);
    // Сообщение создано между T1 и T2; выборка должна начинаться с T1.
    vi.mocked(messageRepository.findResendCandidates).mockResolvedValue([
      { id: 'between' },
    ] as never);
    await resendAfterRestore(7, restoredBreak!, now);
    expect(messageRepository.findResendCandidates).toHaveBeenLastCalledWith(7, brokenAt, now);
    expect(resendMessage).toHaveBeenLastCalledWith(7, 'between');
    expect(redis.del).toHaveBeenCalledExactlyOnceWith('connection:resend-from:7');
    expect(savedBoundaries.has('connection:resend-from:7')).toBe(false);
  });

  it.each(['get', 'set'] as const)(
    'should restore using statusChangedAt when Redis %s fails',
    async (operation) => {
      const error = new Error('Redis unavailable');
      savedBoundaries.set('connection:resend-from:7', '2026-12-11T09:00:00.000Z');
      redis[operation].mockRejectedValueOnce(error);
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        status: 'GROUP_LOST',
        statusChangedAt: brokenAt,
      } as never);

      await setConnectionStatus(7, 'ACTIVE', 'background_check');

      expect(telegramConnectionRepository.changeStatus).toHaveBeenCalledWith(7, 'ACTIVE');
      expect(scheduleConnectionResend).toHaveBeenCalledExactlyOnceWith(7, brokenAt);
      expect(logger.warn).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({
          projectId: 7,
          action: 'save_connection_resend_from',
        })
      );
    }
  );

  it('should keep the earlier statusChangedAt when Redis holds a later break', async () => {
    savedBoundaries.set('connection:resend-from:7', '2026-12-11T11:00:00.000Z');
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'GROUP_LOST',
      statusChangedAt: brokenAt,
    } as never);
    await setConnectionStatus(7, 'ACTIVE', 'background_check');
    expect(scheduleConnectionResend).toHaveBeenCalledExactlyOnceWith(7, brokenAt);
    expect(savedBoundaries.get('connection:resend-from:7')).toBe(brokenAt.toISOString());
  });

  it('should defer without claiming messages when the bot is not running', async () => {
    vi.mocked(getSupportDesk).mockReturnValue(null);
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).not.toHaveBeenCalled();
    expect(scheduleConnectionResend).toHaveBeenCalledWith(7, brokenAt, 300_000);
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('should stop when the project was deleted', async () => {
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(null);
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).not.toHaveBeenCalled();
    expect(scheduleConnectionResend).not.toHaveBeenCalled();
  });

  it('should not schedule another retry when all candidates expired', async () => {
    vi.mocked(messageRepository.findResendCandidates).mockResolvedValue([]);
    vi.mocked(getSupportDesk).mockReturnValue(null);
    await resendAfterRestore(7, brokenAt, now);
    expect(scheduleConnectionResend).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledExactlyOnceWith('connection:resend-from:7');
  });

  it('should report a Redis deletion failure without failing a completed resend', async () => {
    const error = new Error('Redis unavailable');
    redis.del.mockRejectedValueOnce(error);

    await expect(resendAfterRestore(7, brokenAt, now)).resolves.toBeUndefined();

    expect(resendMessage).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        projectId: 7,
        action: 'clear_connection_resend_from',
      })
    );
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });
});
