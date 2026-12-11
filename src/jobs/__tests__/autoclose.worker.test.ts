import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { Job } from 'bullmq';
import type { Project, User } from '../../generated/prisma/client.js';
import type { AutocloseJobData } from '../queues.js';
import { messages, formatMessage } from '../../config/messages.js';
import { defaultSettings } from '../../config/settings.js';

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
  env: {},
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

vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

// Текст посетителю — из текстов проекта; читает настоящий visitor-texts.service
vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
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

const getSupportDesk = vi.fn();

vi.mock('../../bot/bot-registry.js', () => ({
  getSupportDesk: (projectId: number) => getSupportDesk(projectId) as unknown,
  // Личка посетителя пишет ботом проекта из реестра — той же заглушкой sendMessage
  getProjectBot: () => ({ api: deskApi }),
}));

/** Группа поддержки проекта обращения — со стола поддержки из реестра, не из окружения */
const PROJECT_GROUP_ID = -1009876543210;

/** Бот стола поддержки пишет через ту же заглушку sendMessage */
const deskApi = { sendMessage: (...args: unknown[]) => sendMessage(...args) as unknown };

function projectDesk(projectId: number): unknown {
  return {
    api: deskApi,
    projectId,
    groupId: PROJECT_GROUP_ID,
  };
}

const TOPIC_ID = 342;
const CLIENT_TEXT = formatMessage(messages.autoclose.client, {
  days: defaultSettings.autoclose.days,
});
const TOPIC_TEXT = formatMessage(messages.autoclose.topic, {
  days: defaultSettings.autoclose.days,
});

/** Проект без своих значений: сроки и часовой пояс берутся по умолчанию */
function buildProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 1,
    accountId: 1,
    name: 'Сайт',
    publicKey: 'pk_00000000000000000000000000000001',
    timezone: null,
    allowAnyOrigin: false,
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    escalationTgUserId: null,
    widgetSettings: null,
    texts: null,
    wizardSteps: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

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
  it.each([null, 999])('should skip autoclose of a topic the visitor no longer has (%s)', async (topicId) => {
    findById.mockResolvedValue(buildVisitor({ topicId }));
    await runJob();
    expect(updateStatus).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(getSupportDesk).not.toHaveBeenCalled();
  });
  let findById: Mock;
  let updateStatus: Mock;
  let findProject: Mock;
  let sendToUser: Mock;
  let captureError: Mock;
  let visitorChannels: typeof import('../../channels/index.js').visitorChannels;

  async function runJob(
    data: AutocloseJobData = { userId: 'user-1', topicId: TOPIC_ID }
  ): Promise<void> {
    const { startAutocloseWorker } = await import('../autoclose.worker.js');
    startAutocloseWorker();
    if (!capturedProcessor) {
      throw new Error('Autoclose worker did not register a processor');
    }
    await capturedProcessor({ id: 'job-1', data } as Job<AutocloseJobData>);
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    capturedProcessor = null;
    sendMessage.mockResolvedValue({ message_id: 1 });
    getSupportDesk.mockImplementation(projectDesk);

    const userRepo = await import('../../db/repositories/user.repository.js');
    findById = userRepo.userRepository.findById as Mock;
    updateStatus = userRepo.userRepository.updateStatus as Mock;
    updateStatus.mockResolvedValue(undefined);
    findProject = (await import('../../db/repositories/project.repository.js'))
      .projectRepository.findById as Mock;
    findProject.mockResolvedValue(buildProject());
    const settingsRepo = await import('../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);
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

      expect(notify).toHaveBeenCalledWith(user, defaultSettings.autoclose.days);
    });

    it('should tell the widget about the closed status through the channel module', async () => {
      // Посетитель начал в виджете и привязал личку: статус нужен виджету
      const user = buildVisitor({ tgUserId: 777n, webSessionId: 'session-1' });
      findById.mockResolvedValue(user);
      const notify = vi.spyOn(visitorChannels.WEB, 'notifyStatusChanged').mockResolvedValue();

      await runJob();

      expect(notify).toHaveBeenCalledWith(user, 'CLOSED');
    });

    it('should write to the support topic whatever the visitor channel', async () => {
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1' }));

      await runJob();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, TOPIC_TEXT, {
        message_thread_id: TOPIC_ID,
      });
    });

    it('should not write to the personal chat of a web-only visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ webSessionId: 'session-1' }));

      await runJob();

      expect(sendMessage).not.toHaveBeenCalledWith(expect.any(Number), CLIENT_TEXT);
      // Виджету уходит только новый статус, без текста автозакрытия
      expect(sendToUser).toHaveBeenCalledTimes(1);
      expect(sendToUser).toHaveBeenCalledWith('user-1', 'status', { status: 'CLOSED' });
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
      expect(sendMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, TOPIC_TEXT, {
        message_thread_id: TOPIC_ID,
      });
    });

    it('should close the ticket card of a web visitor', async () => {
      const user = buildVisitor({ webSessionId: 'session-1', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await runJob();

      const { updateTicketCard } = await import('../../services/topic.service.js');
      expect(updateTicketCard).toHaveBeenCalledWith(projectDesk(1), 700, user, 'CLOSED');
    });

    it('should close the ticket card of a Telegram visitor', async () => {
      const user = buildVisitor({ tgUserId: 777n, tgFirstName: 'Иван', cardMessageId: 700 });
      findById.mockResolvedValue(user);

      await runJob();

      const { updateTicketCard } = await import('../../services/topic.service.js');
      expect(updateTicketCard).toHaveBeenCalledWith(projectDesk(1), 700, user, 'CLOSED');
    });

    it('should take the support desk of the project of the visitor', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 2, webSessionId: 'session-1' }));

      await runJob();

      expect(getSupportDesk).toHaveBeenCalledWith(2);
    });

    it('should still close the ticket and tell the visitor when the project has no support desk', async () => {
      const { logger } = await import('../../utils/logger.js');
      const { updateTicketCard } = await import('../../services/topic.service.js');
      getSupportDesk.mockReturnValue(null);
      const user = buildVisitor({ tgUserId: 777n, cardMessageId: 700 });
      findById.mockResolvedValue(user);
      const notify = vi.spyOn(visitorChannels.TELEGRAM, 'notifyAutoclosed').mockResolvedValue();

      await runJob();

      expect(updateStatus).toHaveBeenCalledWith('user-1', 'CLOSED');
      expect(notify).toHaveBeenCalledWith(user, defaultSettings.autoclose.days);
      expect(updateTicketCard).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 1, userId: 'user-1', topicId: TOPIC_ID }),
        'Autoclose job: project support desk unavailable, card and topic not updated'
      );
    });

    it('should skip a deleted ticket with a warning and without an error', async () => {
      const { logger } = await import('../../utils/logger.js');
      findById.mockResolvedValue(null);

      await expect(runJob()).resolves.toBeUndefined();

      expect(updateStatus).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', topicId: TOPIC_ID }),
        'Autoclose job: user not found'
      );
    });

    it('should write to the topic of each project in its own group', async () => {
      const groups: Record<number, number> = { 1: -1001111111111, 2: -1002222222222 };
      getSupportDesk.mockImplementation((projectId: number) => ({
        api: deskApi,
        projectId,
        groupId: groups[projectId],
      }));
      findById.mockImplementation((id: string) =>
        Promise.resolve(
          buildVisitor({ id, projectId: id === 'user-1' ? 1 : 2, topicId: id === 'user-1' ? 100 : 200, webSessionId: 'session-1' })
        )
      );

      await runJob({ userId: 'user-1', topicId: 100, days: 7 });
      await runJob({ userId: 'user-2', topicId: 200, days: 7 });

      expect(sendMessage.mock.calls.map((call) => [call[0], call[2]])).toEqual([
        [-1001111111111, { message_thread_id: 100 }],
        [-1002222222222, { message_thread_id: 200 }],
      ]);
    });

    it('should skip a ticket that is not waiting for the client any more', async () => {
      findById.mockResolvedValue(buildVisitor({ tgUserId: 777n, status: 'IN_PROGRESS' }));

      await runJob();

      expect(updateStatus).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('autoclose term of the project', () => {
    const PROJECTS: Record<number, Project> = {
      1: buildProject({ id: 1, autocloseDays: 3 }),
      2: buildProject({ id: 2, autocloseDays: 14 }),
      3: buildProject({ id: 3 }),
    };

    function topicText(): string {
      const call = sendMessage.mock.calls.find((args) => args[0] === PROJECT_GROUP_ID);
      return (call?.[1] as string | undefined) ?? '';
    }

    beforeEach(() => {
      findProject.mockImplementation((id: number) => Promise.resolve(PROJECTS[id] ?? null));
    });

    it('should name the number of days of each project in its own messages', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 1, tgUserId: 777n }));
      await runJob();
      const first = { topic: topicText(), client: sendMessage.mock.calls[0]?.[1] as string };

      sendMessage.mockClear();
      vi.resetModules();
      capturedProcessor = null;
      findById.mockResolvedValue(buildVisitor({ projectId: 2, tgUserId: 777n }));
      await runJob();
      const second = { topic: topicText(), client: sendMessage.mock.calls[0]?.[1] as string };

      expect(first.topic).toBe(formatMessage(messages.autoclose.topic, { days: 3 }));
      expect(first.client).toBe(formatMessage(messages.autoclose.client, { days: 3 }));
      expect(second.topic).toBe(formatMessage(messages.autoclose.topic, { days: 14 }));
      expect(second.client).toBe(formatMessage(messages.autoclose.client, { days: 14 }));
    });

    it('should take the days from the current settings for an old job without them', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 2, webSessionId: 'session-1' }));

      await runJob({ userId: 'user-1', topicId: TOPIC_ID });

      expect(topicText()).toBe(formatMessage(messages.autoclose.topic, { days: 14 }));
    });

    it('should name the days of the job to the topic and the visitor even after the project settings changed', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 2, tgUserId: 777n }));

      await runJob({ userId: 'user-1', topicId: TOPIC_ID, days: 5 });

      // Срок — из задачи, а не из настроек проекта (у проекта 2 — 14 дней), хоть
      // проект и читается: за текстами посетителя
      expect(topicText()).toBe(formatMessage(messages.autoclose.topic, { days: 5 }));
      expect(sendMessage).toHaveBeenCalledWith(
        777,
        formatMessage(messages.autoclose.client, { days: 5 })
      );
    });

    it('should take the visitor text from the texts of the project of the ticket', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 2, tgUserId: 777n }));
      findProject.mockResolvedValue(
        buildProject({
          id: 2,
          autocloseDays: 14,
          texts: { 'autoclose.client': 'В проекте закрываем тикет через {days} дней' },
        })
      );

      await runJob({ userId: 'user-1', topicId: TOPIC_ID, days: 5 });

      expect(findProject).toHaveBeenCalledWith(2);
      expect(sendMessage).toHaveBeenCalledWith(777, 'В проекте закрываем тикет через 5 дней');
      // Текст сотрудникам в тему — общий для всех проектов
      expect(topicText()).toBe(formatMessage(messages.autoclose.topic, { days: 5 }));
    });

    it('should use the default number of days for a project without its own value', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 3 }));

      await runJob();

      expect(topicText()).toBe(TOPIC_TEXT);
    });

    it('should retry the job instead of closing the ticket when the project cannot be read', async () => {
      findById.mockResolvedValue(buildVisitor({ projectId: 1 }));
      findProject.mockRejectedValue(new Error('database is down'));

      await expect(runJob()).rejects.toThrow('database is down');

      expect(updateStatus).not.toHaveBeenCalled();
    });
  });
});
