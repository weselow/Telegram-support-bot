import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { Job } from 'bullmq';
import type { User } from '../../generated/prisma/client.js';
import type { AutocloseJobData } from '../queues.js';
import { messages, formatMessage } from '../../config/messages.js';
import { settings } from '../../config/settings.js';

/**
 * Обработчик задачи не экспортируется, поэтому тест подменяет Worker из BullMQ
 * и забирает переданную в конструктор функцию (как в sla.worker.test.ts).
 */

type AutocloseProcessor = (job: Job<AutocloseJobData>) => Promise<void>;

let capturedProcessor: AutocloseProcessor | null = null;

vi.mock('bullmq', () => {
  class FakeWorker {
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);

    constructor(_name: string, processor: AutocloseProcessor) {
      capturedProcessor = processor;
    }
  }

  return { Worker: FakeWorker };
});

vi.mock('../../config/redis.js', () => ({
  getRedisConnection: () => ({ host: 'localhost', port: 6379 }),
}));

vi.mock('../../config/env.js', () => ({
  env: { SUPPORT_GROUP_ID: '-1001234567890' },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(), updateStatus: vi.fn() },
}));

vi.mock('../../db/repositories/event.repository.js', () => ({
  eventRepository: { create: vi.fn() },
}));

vi.mock('../../services/topic.service.js', () => ({
  updateTicketCard: vi.fn(),
}));

vi.mock('../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

const sendMessage = vi.fn();

vi.mock('../../bot/bot.js', () => ({
  bot: { api: { sendMessage: (...args: unknown[]) => sendMessage(...args) } },
}));

const GROUP_ID = -1001234567890;
const TOPIC_ID = 342;
const CLIENT_TEXT = formatMessage(messages.autoclose.client, { days: settings.autoclose.days });
const TOPIC_TEXT = formatMessage(messages.autoclose.topic, { days: settings.autoclose.days });

function buildVisitor(overrides: Partial<User>): User {
  return {
    id: 'user-1',
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: null,
    topicId: 342,
    cardMessageId: null,
    status: 'WAITING_CLIENT',
    phone: null,
    sourceUrl: null,
    sourceCity: null,
    sourceIp: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

describe('autoclose.worker', () => {
  let findById: Mock;
  let updateStatus: Mock;
  let sendToUser: Mock;
  let captureError: Mock;
  let visitorChannels: typeof import('../../channels/index.js').visitorChannels;

  async function runJob(): Promise<void> {
    const { startAutocloseWorker } = await import('../autoclose.worker.js');
    startAutocloseWorker();
    if (!capturedProcessor) {
      throw new Error('Autoclose worker did not register a processor');
    }
    await capturedProcessor({
      id: 'job-1',
      data: { userId: 'user-1', topicId: TOPIC_ID },
    } as Job<AutocloseJobData>);
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    capturedProcessor = null;
    sendMessage.mockResolvedValue({ message_id: 1 });

    const userRepo = await import('../../db/repositories/user.repository.js');
    findById = userRepo.userRepository.findById as Mock;
    updateStatus = userRepo.userRepository.updateStatus as Mock;
    updateStatus.mockResolvedValue(undefined);
    const eventRepo = await import('../../db/repositories/event.repository.js');
    (eventRepo.eventRepository.create as Mock).mockResolvedValue(undefined);
    sendToUser = (await import('../../http/ws/connection-manager.js')).sendToUser as Mock;
    captureError = (await import('../../config/sentry.js')).captureError as Mock;
    // после resetModules у воркера свой экземпляр словаря каналов — берём тот же
    visitorChannels = (await import('../../channels/index.js')).visitorChannels;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('processAutocloseJob', () => {
    it('should send the autoclose text to the personal chat of a Telegram visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ tgUserId: 777n }));

      await runJob();

      expect(updateStatus).toHaveBeenCalledWith('user-1', 'CLOSED');
      expect(sendMessage).toHaveBeenCalledWith(777, CLIENT_TEXT);
    });

    it('should tell the visitor channels about the autoclose through the channel module', async () => {
      const user = buildVisitor({ tgUserId: 777n });
      findById.mockResolvedValue(user);
      const notify = vi.spyOn(visitorChannels.TELEGRAM, 'notifyAutoclosed').mockResolvedValue();

      await runJob();

      expect(notify).toHaveBeenCalledWith(user);
    });

    it('should write to the support topic whatever the visitor channel', async () => {
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1' }));

      await runJob();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(GROUP_ID, TOPIC_TEXT, {
        message_thread_id: TOPIC_ID,
      });
    });

    it('should not write to the personal chat of a web-only visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1' }));

      await runJob();

      expect(sendMessage).not.toHaveBeenCalledWith(expect.any(Number), CLIENT_TEXT);
      expect(sendToUser).not.toHaveBeenCalled();
    });

    it('should still write to the topic when the personal chat refuses the message', async () => {
      const failure = new Error('Forbidden: bot was blocked by the user');
      findById.mockResolvedValue(buildVisitor({ tgUserId: 777n }));
      sendMessage.mockImplementation((chatId: number) =>
        chatId === 777 ? Promise.reject(failure) : Promise.resolve({ message_id: 1 })
      );

      await runJob();

      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ userId: 'user-1', channel: 'TELEGRAM' })
      );
      expect(sendMessage).toHaveBeenCalledWith(GROUP_ID, TOPIC_TEXT, {
        message_thread_id: TOPIC_ID,
      });
    });

    it('should close the ticket card of a web visitor', async () => {
      const user = buildVisitor({ webSessionId: 'session-1', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await runJob();

      const { updateTicketCard } = await import('../../services/topic.service.js');
      expect(updateTicketCard).toHaveBeenCalledWith(expect.anything(), 700, user, 'CLOSED');
    });

    it('should close the ticket card of a Telegram visitor', async () => {
      const user = buildVisitor({ tgUserId: 777n, tgFirstName: 'Иван', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await runJob();

      const { updateTicketCard } = await import('../../services/topic.service.js');
      expect(updateTicketCard).toHaveBeenCalledWith(expect.anything(), 700, user, 'CLOSED');
    });

    it('should skip a ticket that is not waiting for the client any more', async () => {
      findById.mockResolvedValue(buildVisitor({ tgUserId: 777n, status: 'IN_PROGRESS' }));

      await runJob();

      expect(updateStatus).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });
});
