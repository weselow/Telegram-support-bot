import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { inspect } from 'node:util';
import { Api, GrammyError, HttpError } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';
import type { Project, TelegramConnection } from '../../generated/prisma/client.js';

vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../bot/bot-registry.js', () => ({ connectProjectBot: vi.fn() }));
vi.mock('../bot-info.service.js', () => ({ forgetProjectBotInfo: vi.fn() }));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { updateWizardSteps: vi.fn() },
}));
vi.mock('../../db/repositories/project-domain.repository.js', () => ({
  projectDomainRepository: { findByProjectId: vi.fn() },
}));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: {
    findByProjectId: vi.fn(),
    findByBotId: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

import { parseBotToken, saveWizardBot } from '../wizard-bot.service.js';
import { connectProjectBot } from '../../bot/bot-registry.js';
import { forgetProjectBotInfo } from '../bot-info.service.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { projectDomainRepository } from '../../db/repositories/project-domain.repository.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';
import { recordProjectEvent } from '../project-event.service.js';

vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const SECRET_PART = TOKEN.split(':')[1] ?? '';
const AT = '2026-12-01T00:00:00.000Z';

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: 10,
    accountId: 4,
    name: 'Мебель Дом',
    publicKey: 'pk_00000000000000000000000000000000',
    timezone: null,
    allowAnyOrigin: false,
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    escalationTgUserId: null,
    widgetSettings: null,
    texts: null,
    wizardSteps: { site: AT },
    createdAt: new Date(AT),
    updatedAt: new Date(AT),
    ...overrides,
  };
}

function connection(overrides: Partial<TelegramConnection> = {}): TelegramConnection {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    projectId: 10,
    botId: 123456789n,
    botUsername: 'mebel_dom_support_bot',
    botName: 'Поддержка',
    botTokenEncrypted: 'v1:cipher',
    webhookSecret: 'secret',
    groupId: -1001000000001n,
    groupTitle: 'Поддержка Мебель Дом',
    groupLinkedAt: new Date(AT),
    groupLinkedByTgUserId: 555n,
    status: 'ACTIVE',
    statusChangedAt: null,
    linkCode: null,
    linkCodeExpiresAt: null,
    createdAt: new Date(AT),
    updatedAt: new Date(AT),
    ...overrides,
  };
}

function botInfo(id: number): UserFromGetMe {
  return {
    id,
    is_bot: true,
    first_name: 'Поддержка Мебель Дом',
    username: 'mebel_dom_support_bot',
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  };
}

function apiError(code: number, description: string): GrammyError {
  return new GrammyError(
    `Call to 'getMe' failed! (${String(code)}: ${description})`,
    { ok: false, error_code: code, description },
    'getMe',
    {}
  );
}

/** Ошибка сети grammy: внутри — ошибка fetch с адресом запроса, в адресе токен */
function networkFailure(): HttpError {
  const fetchFailure = Object.assign(
    new Error(`request to https://api.telegram.org/bot${TOKEN}/getMe failed, reason: ECONNRESET`),
    { code: 'ECONNRESET' }
  );
  return new HttpError("Network request for 'getMe' failed!", fetchFailure);
}

function loggedText(): string {
  const { info, warn, error } = vi.mocked(logger);
  return inspect([info.mock.calls, warn.mock.calls, error.mock.calls], { depth: 20 });
}

function savedMarks(): unknown {
  return vi.mocked(projectRepository.updateWizardSteps).mock.calls[0]?.[1];
}

describe('wizard-bot.service', () => {
  let getMe: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    getMe = vi.spyOn(Api.prototype, 'getMe').mockResolvedValue(botInfo(123456789));
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(null);
    vi.mocked(telegramConnectionRepository.findByBotId).mockResolvedValue(null);
    vi.mocked(telegramConnectionRepository.create).mockResolvedValue(connection());
    vi.mocked(telegramConnectionRepository.update).mockResolvedValue(connection());
    vi.mocked(connectProjectBot).mockResolvedValue(undefined);
    vi.mocked(projectDomainRepository.findByProjectId).mockResolvedValue([]);
    vi.mocked(projectRepository.updateWizardSteps).mockImplementation((id, wizardSteps) =>
      Promise.resolve(project({ id, wizardSteps }))
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('parseBotToken', () => {
    it('should give the trimmed token', () => {
      expect(parseBotToken({ token: `  ${TOKEN}\n` })).toBe(TOKEN);
    });

    it.each([
      { token: 'mebel_dom_support_bot' },
      { token: '@mebel_dom_support_bot' },
      { token: '123456789' },
      { token: '123456789:short' },
      { token: `${TOKEN} ${TOKEN}` },
      { token: `https://api.telegram.org/bot${TOKEN}` },
      { token: 123456789 },
      {},
      null,
      'token',
    ])('should refuse %j', (body) => {
      expect(parseBotToken(body)).toBeNull();
    });
  });

  describe('saveWizardBot', () => {
    it('should check the token, save a new connection, connect the bot and mark the step', async () => {
      const view = await saveWizardBot(project(), TOKEN);

      expect(telegramConnectionRepository.create).toHaveBeenCalledWith({
        projectId: 10,
        botId: 123456789n,
        botUsername: 'mebel_dom_support_bot',
        botName: 'Поддержка Мебель Дом',
        botToken: TOKEN,
      });
      expect(connectProjectBot).toHaveBeenCalledWith(10);
      expect(recordProjectEvent).toHaveBeenCalledWith(10, {
        kind: 'BOT', code: 'BOT_CONNECTED', severity: 'INFO',
      });
      expect(forgetProjectBotInfo).toHaveBeenCalledWith(10, 'bot saved in wizard');
      expect(savedMarks()).toEqual({ site: AT, bot: expect.any(String) as string });
      expect(view).toMatchObject({ steps: { site: true, bot: true }, current: 'group' });
      expect(loggedText()).not.toContain(SECRET_PART);
    });

    it('should mark the step only after the bot is connected', async () => {
      const order: string[] = [];
      vi.mocked(connectProjectBot).mockImplementation(() => {
        order.push('connect');
        return Promise.resolve();
      });
      vi.mocked(projectRepository.updateWizardSteps).mockImplementation((id, wizardSteps) => {
        order.push('mark');
        return Promise.resolve(project({ id, wizardSteps }));
      });

      await saveWizardBot(project(), TOKEN);

      expect(order).toEqual(['connect', 'mark']);
    });

    it('should update the token of the same bot and keep its group', async () => {
      const marks = { site: AT, bot: AT, group: AT };
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(connection());
      vi.mocked(telegramConnectionRepository.findByBotId).mockResolvedValue(connection());

      const view = await saveWizardBot(project({ wizardSteps: marks }), TOKEN);

      expect(telegramConnectionRepository.update).toHaveBeenCalledWith(10, {
        botId: 123456789n,
        botUsername: 'mebel_dom_support_bot',
        botName: 'Поддержка Мебель Дом',
        botToken: TOKEN,
      });
      expect(telegramConnectionRepository.create).not.toHaveBeenCalled();
      expect(savedMarks()).toEqual(marks);
      expect(typeof view).toBe('object');
    });

    it('should make a revoked connection of the same bot active again', async () => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(
        connection({ status: 'TOKEN_REVOKED' })
      );

      await saveWizardBot(project(), TOKEN);

      expect(telegramConnectionRepository.update).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ status: 'ACTIVE' })
      );
    });

    it('should drop the group of the previous bot when the bot changes', async () => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(
        connection({ botId: 987654321n })
      );

      await saveWizardBot(project({ wizardSteps: { site: AT, bot: AT, group: AT } }), TOKEN);

      expect(telegramConnectionRepository.update).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ groupId: null, groupTitle: null, status: 'ACTIVE' })
      );
      expect(savedMarks()).toEqual({ site: AT, bot: AT });
    });

    it.each([
      [401, 'Unauthorized'],
      [404, 'Not Found'],
    ])('should answer TOKEN_REJECTED on getMe %i and save nothing', async (code, description) => {
      getMe.mockRejectedValue(apiError(code, description));

      await expect(saveWizardBot(project(), TOKEN)).resolves.toBe('TOKEN_REJECTED');

      expect(getMe).toHaveBeenCalledTimes(1);
      expect(telegramConnectionRepository.create).not.toHaveBeenCalled();
      expect(connectProjectBot).not.toHaveBeenCalled();
      expect(captureError).not.toHaveBeenCalled();
    });

    it('should retry a network failure once and go on when Telegram answers', async () => {
      vi.useFakeTimers();
      getMe.mockRejectedValueOnce(networkFailure()).mockResolvedValueOnce(botInfo(123456789));

      const saving = saveWizardBot(project(), TOKEN);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(saving).resolves.toMatchObject({ current: 'group' });
      expect(getMe).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 10, code: 'ECONNRESET' }),
        'Could not check the bot token, retrying'
      );
    });

    it('should answer TELEGRAM_UNAVAILABLE after two failures, report it without the token', async () => {
      vi.useFakeTimers();
      getMe.mockRejectedValue(apiError(502, 'Bad Gateway'));

      const saving = saveWizardBot(project(), TOKEN);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(saving).resolves.toBe('TELEGRAM_UNAVAILABLE');
      expect(getMe).toHaveBeenCalledTimes(2);
      expect(captureError).toHaveBeenCalledWith(expect.any(GrammyError), {
        action: 'checkWizardBotToken',
        accountId: 4,
        projectId: 10,
      });
      expect(telegramConnectionRepository.create).not.toHaveBeenCalled();
    });

    it('should not write the token to the log when the network fails', async () => {
      vi.useFakeTimers();
      getMe.mockRejectedValue(networkFailure());

      const saving = saveWizardBot(project(), TOKEN);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(saving).resolves.toBe('TELEGRAM_UNAVAILABLE');
      expect(loggedText()).not.toContain(SECRET_PART);
    });

    it('should answer BOT_TAKEN for a bot of another project and save nothing', async () => {
      vi.mocked(telegramConnectionRepository.findByBotId).mockResolvedValue(
        connection({ projectId: 77 })
      );

      await expect(saveWizardBot(project(), TOKEN)).resolves.toBe('BOT_TAKEN');

      expect(telegramConnectionRepository.create).not.toHaveBeenCalled();
      expect(telegramConnectionRepository.update).not.toHaveBeenCalled();
      expect(connectProjectBot).not.toHaveBeenCalled();
      expect(projectRepository.updateWizardSteps).not.toHaveBeenCalled();
    });

    it('should answer BOT_TAKEN when another project took the bot between check and save', async () => {
      vi.mocked(telegramConnectionRepository.create).mockRejectedValue(
        Object.assign(new Error('Unique constraint failed on bot_id'), { code: 'P2002' })
      );

      await expect(saveWizardBot(project(), TOKEN)).resolves.toBe('BOT_TAKEN');

      expect(connectProjectBot).not.toHaveBeenCalled();
    });

    it('should pass other database failures up', async () => {
      const error = new Error('db down');
      vi.mocked(telegramConnectionRepository.create).mockRejectedValue(error);

      await expect(saveWizardBot(project(), TOKEN)).rejects.toBe(error);
    });

    it('should answer WEBHOOK_FAILED and unmark the step when the bot cannot be connected', async () => {
      const error = networkFailure();
      vi.mocked(connectProjectBot).mockRejectedValue(error);

      await expect(
        saveWizardBot(project({ wizardSteps: { site: AT, bot: AT } }), TOKEN)
      ).resolves.toBe('WEBHOOK_FAILED');

      expect(telegramConnectionRepository.create).toHaveBeenCalled();
      expect(savedMarks()).toEqual({ site: AT });
      expect(captureError).toHaveBeenCalledWith(error, {
        action: 'connectWizardBot',
        accountId: 4,
        projectId: 10,
      });
      expect(loggedText()).not.toContain(SECRET_PART);
    });
  });
});
