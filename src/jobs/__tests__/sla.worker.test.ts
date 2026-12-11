import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Job } from 'bullmq';
import type { Project } from '../../generated/prisma/client.js';
import { messages, formatMessage } from '../../config/messages.js';
import { defaultSettings } from '../../config/settings.js';
import type { SlaJobData } from '../queues.js';

/**
 * Обработчик задачи не экспортируется, поэтому тест подменяет Worker из BullMQ
 * и забирает переданную в конструктор функцию. Заодно это проверяет, что импорт
 * модуля сам по себе не открывает соединение с Redis.
 */

/** Проект без своих значений: сроки берутся по умолчанию */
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

type SlaProcessor = (job: Job<SlaJobData>) => Promise<void>;

let capturedProcessor: SlaProcessor | null = null;

vi.mock('bullmq', () => {
  class FakeWorker {
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);

    constructor(_name: string, processor: SlaProcessor) {
      capturedProcessor = processor;
    }
  }

  return { Worker: FakeWorker };
});

vi.mock('../../config/redis.js', () => ({
  getRedisConnection: () => ({ host: 'localhost', port: 6379 }),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/event.repository.js', () => ({
  eventRepository: { create: vi.fn() },
}));

vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));

const sendMessage = vi.fn();

const getSupportDesk = vi.fn();

vi.mock('../../bot/bot-registry.js', () => ({
  getSupportDesk: (projectId: number) => getSupportDesk(projectId) as unknown,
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

// formatAdminMentions намеренно остаётся настоящим: тест должен видеть ту же
// строку упоминаний, которая уходит в Telegram
vi.mock('../../services/group.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/group.service.js')>();
  return { ...actual, getGroupAdmins: vi.fn(), sendDmToAdmins: vi.fn() };
});

describe('sla.worker', () => {
  let findById: Mock;
  let findProject: Mock;
  let getGroupAdmins: Mock;
  let sendDmToAdmins: Mock;
  let findAccount: Mock;

  async function runJob(data: SlaJobData): Promise<void> {
    const { startSlaWorker } = await import('../sla.worker.js');
    startSlaWorker();
    if (!capturedProcessor) {
      throw new Error('SLA worker did not register a processor');
    }
    await capturedProcessor({ id: 'job-1', data } as Job<SlaJobData>);
  }

  function sentTopicText(): string {
    return sendMessage.mock.calls[0]?.[1] as string;
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    capturedProcessor = null;
    sendMessage.mockResolvedValue({ message_id: 1 });
    getSupportDesk.mockImplementation(projectDesk);

    const repo = await import('../../db/repositories/user.repository.js');
    findById = repo.userRepository.findById as Mock;
    findById.mockResolvedValue({ id: 'user-1', projectId: 1, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });
    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue(buildProject());
    // Владелец без Telegram-номера: старший не известен, сообщение уходит администраторам
    findAccount = (await import('../../db/repositories/account.repository.js')).accountRepository
      .findById as Mock;
    findAccount.mockResolvedValue({ id: 1, tgUserId: null });

    const group = await import('../../services/group.service.js');
    getGroupAdmins = group.getGroupAdmins as Mock;
    sendDmToAdmins = group.sendDmToAdmins as Mock;
    getGroupAdmins.mockResolvedValue([
      { userId: 42, firstName: 'Иван', username: undefined, isOwner: true },
    ]);
    sendDmToAdmins.mockResolvedValue(undefined);
  });

  describe('processSlaJob', () => {
    it.each([null, 999])('should skip the SLA reminder of a topic the visitor no longer has (%s)', async (topicId) => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 1, status: 'NEW', topicId });
      await runJob({ userId: 'user-1', topicId: 100, level: 'first' });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(getSupportDesk).not.toHaveBeenCalled();
    });
    it.each(['first', 'second', 'escalation'] as const)('should record SLA_REMINDER after the %s reminder is sent', async (level) => {
      const { eventRepository } = await import('../../db/repositories/event.repository.js');
      vi.mocked(eventRepository.create).mockImplementation(() => {
        expect(sendMessage).toHaveBeenCalled();
        return Promise.resolve({} as Awaited<ReturnType<typeof eventRepository.create>>);
      });
      await runJob({ userId: 'user-1', topicId: 100, level });
      expect(eventRepository.create).toHaveBeenCalledWith({ userId: 'user-1', eventType: 'SLA_REMINDER', newValue: level });
    });

    it('should finish the reminder when recording its event fails', async () => {
      const { eventRepository } = await import('../../db/repositories/event.repository.js');
      const { captureError } = await import('../../config/sentry.js');
      const { logger } = await import('../../utils/logger.js');
      const error = new Error('Не удалось записать событие');
      vi.mocked(eventRepository.create).mockRejectedValueOnce(error);
      await expect(runJob({ userId: 'user-1', topicId: 100, level: 'first' })).resolves.toBeUndefined();
      expect(captureError).toHaveBeenCalledWith(error, expect.objectContaining({ action: 'recordSlaReminder' }));
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ error, userId: 'user-1' }), expect.any(String));
    });

    it('should not record a reminder that could not be sent', async () => {
      const { eventRepository } = await import('../../db/repositories/event.repository.js');
      sendMessage.mockRejectedValueOnce(new Error('Отказ Telegram'));
      await expect(runJob({ userId: 'user-1', topicId: 100, level: 'first' })).rejects.toThrow('Отказ Telegram');
      expect(eventRepository.create).not.toHaveBeenCalled();
    });

    it('should send the topic reminder as html', async () => {
      await runJob({ userId: 'user-1', topicId: 100, level: 'first' });

      expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({ parse_mode: 'HTML' });
    });

    it('should mention an admin without a username as an html link', async () => {
      await runJob({ userId: 'user-1', topicId: 100, level: 'first' });

      expect(sentTopicText()).toContain('<a href="tg://user?id=42">Иван</a>');
    });

    it('should not break on an admin name with markdown characters', async () => {
      getGroupAdmins.mockResolvedValue([
        { userId: 42, firstName: 'Иван _*[шеф]*_', username: undefined, isOwner: true },
      ]);

      await runJob({ userId: 'user-1', topicId: 100, level: 'second' });

      expect(sentTopicText()).toContain('<a href="tg://user?id=42">Иван _*[шеф]*_</a>');
    });

    it('should remind in the group of the project of the visitor', async () => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 2, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });

      await runJob({ userId: 'user-1', topicId: 100, level: 'first' });

      expect(getSupportDesk).toHaveBeenCalledWith(2);
      expect(getGroupAdmins).toHaveBeenCalledWith(projectDesk(2));
      expect(sendMessage.mock.calls[0]?.[0]).toBe(PROJECT_GROUP_ID);
    });

    it('should skip the reminder with a warning when the project has no support desk', async () => {
      const { logger } = await import('../../utils/logger.js');
      getSupportDesk.mockReturnValue(null);

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(getGroupAdmins).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(sendDmToAdmins).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 1, userId: 'user-1', topicId: 100 }),
        'SLA job: project support desk unavailable, skipping'
      );
    });

    it('should skip a closed ticket', async () => {
      findById.mockResolvedValue({ id: 'user-1', status: 'CLOSED', tgFirstName: 'Пётр' });

      await runJob({ userId: 'user-1', topicId: 100, level: 'first' });

      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('should skip a deleted ticket with a warning and without an error', async () => {
      const { logger } = await import('../../utils/logger.js');
      findById.mockResolvedValue(null);

      await expect(
        runJob({ userId: 'user-1', topicId: 100, level: 'first' })
      ).resolves.toBeUndefined();

      expect(sendMessage).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', topicId: 100 }),
        'SLA job: user not found'
      );
    });

    it('should send each project its reminder in its own group', async () => {
      const groups: Record<number, number> = { 1: -1001111111111, 2: -1002222222222 };
      getSupportDesk.mockImplementation((projectId: number) => ({
        api: deskApi,
        projectId,
        groupId: groups[projectId],
      }));
      findById.mockImplementation((id: string) =>
        Promise.resolve({ id, projectId: id === 'user-1' ? 1 : 2, status: 'NEW', topicId: id === 'user-1' ? 100 : 200, tgFirstName: 'Пётр' })
      );

      await runJob({ userId: 'user-1', topicId: 100, level: 'first', minutes: 10 });
      await runJob({ userId: 'user-2', topicId: 200, level: 'first', minutes: 10 });

      expect(sendMessage.mock.calls.map((call) => [call[0], call[2]])).toEqual([
        [-1001111111111, expect.objectContaining({ message_thread_id: 100 })],
        [-1002222222222, expect.objectContaining({ message_thread_id: 200 })],
      ]);
    });
  });

  describe('reminder terms of the project', () => {
    const PROJECTS: Record<number, Project> = {
      1: buildProject({
        id: 1,
        slaFirstReminderMinutes: 5,
        slaSecondReminderMinutes: 15,
        slaEscalationMinutes: 60,
      }),
      2: buildProject({
        id: 2,
        slaFirstReminderMinutes: 20,
        slaSecondReminderMinutes: 45,
        slaEscalationMinutes: 240,
      }),
      3: buildProject({ id: 3 }),
    };

    beforeEach(() => {
      findProject.mockImplementation((id: number) => Promise.resolve(PROJECTS[id] ?? null));
    });

    async function reminderTexts(projectId: number): Promise<string[]> {
      findById.mockResolvedValue({ id: 'user-1', projectId, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });
      const texts: string[] = [];
      for (const level of ['first', 'second', 'escalation'] as const) {
        sendMessage.mockClear();
        await runJob({ userId: 'user-1', topicId: 100, level });
        texts.push(sentTopicText());
      }
      return texts;
    }

    it('should name the minutes of each project in its own reminders', async () => {
      const [first1, second1, escalation1] = await reminderTexts(1);
      const [first2, second2, escalation2] = await reminderTexts(2);

      expect(first1).toContain(formatMessage(messages.sla.first, { minutes: 5 }));
      expect(second1).toContain(formatMessage(messages.sla.second, { minutes: 15 }));
      expect(escalation1).toContain(formatMessage(messages.sla.escalation, { hours: 1 }));
      expect(first2).toContain(formatMessage(messages.sla.first, { minutes: 20 }));
      expect(second2).toContain(formatMessage(messages.sla.second, { minutes: 45 }));
      expect(escalation2).toContain(formatMessage(messages.sla.escalation, { hours: 4 }));
    });

    it('should name the hours of the project in the escalation dm', async () => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 2, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(sendDmToAdmins.mock.calls[0]?.[2]).toContain('более 4 часов');
    });

    it('should use the default terms for a project without its own values', async () => {
      const [first, second, escalation] = await reminderTexts(3);

      const defaults = defaultSettings.sla;
      expect(first).toContain(
        formatMessage(messages.sla.first, { minutes: defaults.firstReminderMinutes })
      );
      expect(second).toContain(
        formatMessage(messages.sla.second, { minutes: defaults.secondReminderMinutes })
      );
      expect(escalation).toContain(
        formatMessage(messages.sla.escalation, { hours: defaults.escalationMinutes / 60 })
      );
    });

    it('should take the minutes from the current settings for an old job without them', async () => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 2, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });
      const oldJob = { userId: 'user-1', topicId: 100, level: 'second' } as const;

      await runJob(oldJob);

      expect(sentTopicText()).toContain(formatMessage(messages.sla.second, { minutes: 45 }));
    });

    it('should name the minutes of the job even after the project settings changed', async () => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 2, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });

      await runJob({ userId: 'user-1', topicId: 100, level: 'first', minutes: 7 });

      expect(sentTopicText()).toContain(formatMessage(messages.sla.first, { minutes: 7 }));
      expect(findProject).not.toHaveBeenCalled();
    });

    it('should name the hours of the job in the escalation reminder and dm', async () => {
      findById.mockResolvedValue({ id: 'user-1', projectId: 2, status: 'NEW', topicId: 100, tgFirstName: 'Пётр' });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation', minutes: 90 });

      expect(sentTopicText()).toContain(formatMessage(messages.sla.escalation, { hours: 1.5 }));
      expect(sendDmToAdmins.mock.calls[0]?.[2]).toContain('более 1.5 часов');
    });

    it('should fail the job so it is retried when the project cannot be read', async () => {
      findProject.mockRejectedValue(new Error('database is down'));

      await expect(runJob({ userId: 'user-1', topicId: 100, level: 'first' })).rejects.toThrow(
        'database is down'
      );
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('escalation dm', () => {
    function dmText(): string {
      return sendDmToAdmins.mock.calls[0]?.[2] as string;
    }

    it('should not send a dm below the escalation level', async () => {
      await runJob({ userId: 'user-1', topicId: 100, level: 'second' });

      expect(sendDmToAdmins).not.toHaveBeenCalled();
    });

    it('should use html markup in the dm template', async () => {
      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(dmText()).toContain('<b>SLA BREACH</b>');
      // Ссылка ведёт в группу проекта обращения, без приставки -100
      expect(dmText()).toContain('<a href="https://t.me/c/9876543210/100">Открыть тикет</a>');
    });

    it('should escape the visitor name in the dm', async () => {
      // Имя администратора выбирает владелец группы, а это имя приходит от
      // кого угодно — самое опасное место из трёх
      findById.mockResolvedValue({
        id: 'user-1',
        status: 'NEW',
        topicId: 100,
        tgFirstName: '<b>Ку</b> & <a href="http://зло">клик</a>',
      });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(dmText()).toContain(
        'Пользователь: &lt;b&gt;Ку&lt;/b&gt; &amp; &lt;a href="http://зло"&gt;клик&lt;/a&gt;'
      );
      expect(dmText()).not.toContain('<b>Ку</b>');
    });

    function seniorDms(): unknown[][] {
      return sendMessage.mock.calls.filter((call) => call[0] !== PROJECT_GROUP_ID);
    }

    it('should send the dm to the senior chosen in the project and not to the admins', async () => {
      findProject.mockResolvedValue(buildProject({ escalationTgUserId: 600n }));
      findAccount.mockResolvedValue({ id: 1, tgUserId: 555n });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(seniorDms()).toEqual([
        [600, expect.stringContaining('SLA BREACH'), { parse_mode: 'HTML' }],
      ]);
      expect(sendDmToAdmins).not.toHaveBeenCalled();
    });

    it('should send the dm to the account owner when no senior is chosen', async () => {
      findAccount.mockResolvedValue({ id: 1, tgUserId: 555n });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(seniorDms().map((call) => call[0])).toEqual([555]);
      expect(sendDmToAdmins).not.toHaveBeenCalled();
    });

    it('should notify the other admins and report when the senior has not started the bot', async () => {
      const { captureError } = await import('../../config/sentry.js');
      findProject.mockResolvedValue(buildProject({ escalationTgUserId: 42n }));
      getGroupAdmins.mockResolvedValue([
        { userId: 42, firstName: 'Иван', username: undefined, isOwner: true },
        { userId: 43, firstName: 'Ольга', username: undefined, isOwner: false },
      ]);
      sendMessage.mockImplementation((chatId: number) =>
        chatId === 42 ? Promise.reject(new Error('Forbidden')) : Promise.resolve({ message_id: 1 })
      );

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(sendDmToAdmins.mock.calls[0]?.[1]).toEqual([
        { userId: 43, firstName: 'Ольга', username: undefined, isOwner: false },
      ]);
      expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
        action: 'sendEscalationDm',
        projectId: 1,
        seniorId: 42,
      });
    });

    it('should notify the admins when the senior cannot be read', async () => {
      findProject
        .mockResolvedValueOnce(buildProject())
        .mockRejectedValueOnce(new Error('database is down'));

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(sendDmToAdmins).toHaveBeenCalledTimes(1);
    });

    it('should fall back to a placeholder when the visitor has no name', async () => {
      findById.mockResolvedValue({ id: 'user-1', status: 'NEW', topicId: 100, tgFirstName: null });

      await runJob({ userId: 'user-1', topicId: 100, level: 'escalation' });

      expect(dmText()).toContain('Пользователь: Пользователь');
    });
  });
});
