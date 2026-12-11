import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { User } from '../../generated/prisma/client.js';
import { visitorChannels } from '../index.js';
import { notifyVisitorChannels } from '../notify.js';
import { recordTelegramFailure } from '../../services/project-event.service.js';

vi.mock('../../services/project-event.service.js', () => ({ recordTelegramFailure: vi.fn() }));

vi.mock('../../bot/bot-registry.js', () => ({
  getProjectBot: () => ({ api: { sendMessage: vi.fn() } }),
}));

vi.mock('../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

function buildVisitor(overrides: Partial<User>): User {
  return {
    id: 'user-1',
    projectId: 1,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: null,
    topicId: 342,
    cardMessageId: null,
    status: 'IN_PROGRESS',
    phone: null,
    sourceUrl: null,
    sourceCity: null,
    sourceIp: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

describe('notify', () => {
  let captureError: Mock;
  let logError: Mock;
  let webNotify: Mock;
  let telegramNotify: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();
    captureError = (await import('../../config/sentry.js')).captureError as Mock;
    logError = (await import('../../utils/logger.js')).logger.error as Mock;

    webNotify = vi.fn().mockResolvedValue(undefined);
    telegramNotify = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockImplementation(webNotify);
    visitorChannels.TELEGRAM.notifyStatusChanged = telegramNotify;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete visitorChannels.TELEGRAM.notifyStatusChanged;
  });

  describe('notifyVisitorChannels', () => {
    it('should call every channel the visitor is attached to, personal chat first', async () => {
      const visitor = buildVisitor({ tgUserId: 123n, webSessionId: 'session-1' });

      await notifyVisitorChannels(visitor, 'notifyStatusChanged', (channel) =>
        channel.notifyStatusChanged?.(visitor, 'CLOSED')
      );

      expect(telegramNotify).toHaveBeenCalledWith(visitor, 'CLOSED');
      expect(webNotify).toHaveBeenCalledWith(visitor, 'CLOSED');
      const telegramOrder = telegramNotify.mock.invocationCallOrder[0] ?? 0;
      const webOrder = webNotify.mock.invocationCallOrder[0] ?? 0;
      expect(telegramOrder).toBeLessThan(webOrder);
    });

    it('should skip channels the visitor is not attached to', async () => {
      const visitor = buildVisitor({ webSessionId: 'session-1' });

      await notifyVisitorChannels(visitor, 'notifyStatusChanged', (channel) =>
        channel.notifyStatusChanged?.(visitor, 'CLOSED')
      );

      expect(telegramNotify).not.toHaveBeenCalled();
      expect(webNotify).toHaveBeenCalledTimes(1);
    });

    it('should skip a channel that has no function for the event', async () => {
      const visitor = buildVisitor({ tgUserId: 123n });
      const notifyChannelLinked = vi.fn();
      visitorChannels.WEB.notifyChannelLinked = notifyChannelLinked;

      await expect(
        notifyVisitorChannels(visitor, 'notifyChannelLinked', (channel) =>
          channel.notifyChannelLinked?.(visitor, '@ivan')
        )
      ).resolves.toBeUndefined();

      expect(notifyChannelLinked).not.toHaveBeenCalled();
    });

    it('should log and capture a failure and still notify the next channel', async () => {
      const visitor = buildVisitor({ tgUserId: 123n, webSessionId: 'session-1' });
      const failure = new Error('Bot was blocked by the user');
      telegramNotify.mockRejectedValue(failure);

      await expect(
        notifyVisitorChannels(visitor, 'notifyStatusChanged', (channel) =>
          channel.notifyStatusChanged?.(visitor, 'CLOSED')
        )
      ).resolves.toBeUndefined();

      expect(webNotify).toHaveBeenCalledTimes(1);
      expect(recordTelegramFailure).toHaveBeenCalledWith(visitor.projectId, failure, 'visitor');
      expect(captureError).toHaveBeenCalledWith(failure, {
        userId: 'user-1',
        channel: 'TELEGRAM',
        action: 'notifyStatusChanged',
      });
      expect(logError).toHaveBeenCalledWith(
        { error: failure, userId: 'user-1', channel: 'TELEGRAM', action: 'notifyStatusChanged' },
        'Failed to notify visitor channel'
      );
    });

    it('should catch a function that throws instead of returning a promise', async () => {
      const visitor = buildVisitor({ webSessionId: 'session-1' });
      webNotify.mockImplementation(() => {
        throw new Error('Socket closed');
      });

      await expect(
        notifyVisitorChannels(visitor, 'notifyStatusChanged', (channel) =>
          channel.notifyStatusChanged?.(visitor, 'CLOSED')
        )
      ).resolves.toBeUndefined();

      expect(captureError).toHaveBeenCalledTimes(1);
    });
  });
});
