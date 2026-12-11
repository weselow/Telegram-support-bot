import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resendAfterRestore } from '../connection-watch.service.js';
import { messageRepository } from '../../db/repositories/message.repository.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { getSupportDesk } from '../../bot/bot-registry.js';
import { resendMessage } from '../resend.service.js';
import { scheduleConnectionResend } from '../../jobs/queues.js';

vi.mock('../../db/repositories/message.repository.js', () => ({
  messageRepository: { findResendCandidates: vi.fn() },
}));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findByProjectId: vi.fn() },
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
  });

  it('should stop on 429 and defer remaining messages until the next check', async () => {
    vi.mocked(resendMessage).mockResolvedValueOnce({
      status: 'failed',
      record: { deliveryError: 'TOPIC: Too Many Requests: retry after 900' },
    } as never);
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).toHaveBeenCalledTimes(1);
    expect(scheduleConnectionResend).toHaveBeenCalledWith(7, brokenAt, 900_000);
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

  it('should defer without claiming messages when the bot is not running', async () => {
    vi.mocked(getSupportDesk).mockReturnValue(null);
    await resendAfterRestore(7, brokenAt, now);
    expect(resendMessage).not.toHaveBeenCalled();
    expect(scheduleConnectionResend).toHaveBeenCalledWith(7, brokenAt, 300_000);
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
  });
});
