import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, TelegramConnection } from '../../generated/prisma/client.js';

vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { findByProjectId: vi.fn(), update: vi.fn() },
}));
vi.mock('../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  connectProjectBot: vi.fn(),
}));
vi.mock('../wizard-bot.service.js', () => ({ askTelegram: vi.fn() }));
vi.mock('../connection-watch.service.js', async () => {
  const { isBotNotRunningError } = await vi.importActual<
    typeof import('../connection-watch.service.js')
  >('../connection-watch.service.js');
  return { checkProjectConnection: vi.fn(), isBotNotRunningError, setConnectionStatus: vi.fn() };
});
vi.mock('../bot-info.service.js', () => ({ forgetProjectBotInfo: vi.fn() }));
vi.mock('../project-event.service.js', () => ({ recordProjectEvent: vi.fn() }));
vi.mock('../../jobs/queues.js', () => ({ scheduleConnectionResend: vi.fn() }));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { telegramConnectionRepository as connections } from '../../db/repositories/telegram-connection.repository.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { connectProjectBot, getProjectBot } from '../../bot/bot-registry.js';
import { askTelegram } from '../wizard-bot.service.js';
import { checkProjectConnection, setConnectionStatus } from '../connection-watch.service.js';
import { forgetProjectBotInfo } from '../bot-info.service.js';
import { recordProjectEvent } from '../project-event.service.js';
import { scheduleConnectionResend } from '../../jobs/queues.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';
import {
  checkTelegramSettings,
  getTelegramBotUsername,
  getTelegramSettings,
  replaceBotToken,
} from '../telegram-settings.service.js';

const project = { id: 10, accountId: 4 } as Project;
const token = `123456:${'a'.repeat(35)}`;
const time = new Date('2026-12-01T12:00:00Z');
const connection: TelegramConnection = {
  id: 'connection',
  projectId: 10,
  botId: 123456n,
  botUsername: 'support_bot',
  botName: 'Поддержка',
  botTokenEncrypted: 'secret-cipher',
  webhookSecret: 'secret-hook',
  groupId: -100123n,
  groupTitle: 'Поддержка сайта',
  groupLinkedAt: time,
  groupLinkedByTgUserId: 555n,
  status: 'ACTIVE',
  statusChangedAt: time,
  linkCode: null,
  linkCodeExpiresAt: null,
  createdAt: time,
  updatedAt: time,
};
const me = {
  id: 123456,
  is_bot: true,
  first_name: 'Поддержка',
  username: 'support_bot',
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
} as const;

describe('telegram-settings.service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(connections.findByProjectId).mockResolvedValue(connection);
    vi.mocked(askTelegram).mockResolvedValue(me);
  });

  it('should replace the token of the same bot, restart it and keep the group', async () => {
    expect(await replaceBotToken(project, token)).toBeNull();
    expect(connections.update).toHaveBeenCalledExactlyOnceWith(10, {
      botToken: token,
      botName: 'Поддержка',
      botUsername: 'support_bot',
    });
    expect(forgetProjectBotInfo).toHaveBeenCalledWith(10, 'bot token replaced');
    expect(connectProjectBot).toHaveBeenCalledWith(10);
    expect(recordProjectEvent).toHaveBeenCalledWith(10, {
      kind: 'BOT',
      code: 'BOT_TOKEN_REPLACED',
      severity: 'INFO',
    });
  });

  it('should refuse the token of another bot with 409 OTHER_BOT and change nothing', async () => {
    vi.mocked(askTelegram).mockResolvedValue({ ...me, id: 999999 });
    expect(await replaceBotToken(project, token)).toBe('OTHER_BOT');
    expect(connections.update).not.toHaveBeenCalled();
    expect(connectProjectBot).not.toHaveBeenCalled();
    expect(forgetProjectBotInfo).not.toHaveBeenCalled();
    expect(recordProjectEvent).not.toHaveBeenCalled();
  });

  it('should read the connected bot username without consulting the registry', async () => {
    expect(await getTelegramBotUsername(project)).toBe('support_bot');
    expect(getProjectBot).not.toHaveBeenCalled();
    expect(checkProjectConnection).not.toHaveBeenCalled();
  });

  it.each(['TOKEN_REJECTED', 'TELEGRAM_UNAVAILABLE'] as const)(
    'should keep the connection on %s',
    async (refusal) => {
      vi.mocked(askTelegram).mockResolvedValue(refusal);
      expect(await replaceBotToken(project, token)).toBe(refusal);
      expect(connections.update).not.toHaveBeenCalled();
    }
  );

  it('should refuse replacement when no bot is connected', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue(null);
    expect(await replaceBotToken(project, token)).toBe('BOT_NOT_CONNECTED');
    expect(connections.update).not.toHaveBeenCalled();
  });

  it('should answer 502 WEBHOOK_FAILED when the bot does not start, keeping the new token', async () => {
    vi.mocked(connectProjectBot).mockRejectedValue(new Error(`https://telegram/bot${token}`));
    expect(await replaceBotToken(project, token)).toBe('WEBHOOK_FAILED');
    expect(connections.update).toHaveBeenCalled();
    expect(recordProjectEvent).not.toHaveBeenCalled();
  });

  it('should not write the token to the log or the answer', async () => {
    vi.mocked(connectProjectBot).mockRejectedValue(new Error(`https://telegram/bot${token}`));
    expect(JSON.stringify(await replaceBotToken(project, token))).not.toContain(token);
    const calls = [
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.info).mock.calls,
      ...vi.mocked(captureError).mock.calls,
    ];
    const output = JSON.stringify(
      calls.flat().map((value: unknown) => (value instanceof Error ? value.message : value))
    );
    expect(output).not.toContain(token);
  });

  it('should make a revoked connection active and schedule the resend after a new token', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue({
      ...connection,
      status: 'TOKEN_REVOKED',
    });
    vi.mocked(connectProjectBot).mockRejectedValueOnce(new Error('network'));
    expect(await replaceBotToken(project, token)).toBe('WEBHOOK_FAILED');
    expect(await replaceBotToken(project, token)).toBeNull();
    expect(connections.update).toHaveBeenNthCalledWith(3, 10, { status: 'ACTIVE' });
    expect(vi.mocked(connections.update).mock.invocationCallOrder[2]).toBeGreaterThan(
      vi.mocked(connectProjectBot).mock.invocationCallOrder[1] ?? 0
    );
    expect(scheduleConnectionResend).toHaveBeenCalledWith(10, time);
    expect(scheduleConnectionResend).toHaveBeenCalledTimes(1);
    expect(recordProjectEvent).toHaveBeenCalledExactlyOnceWith(10, {
      kind: 'BOT',
      code: 'BOT_TOKEN_REPLACED',
      severity: 'INFO',
    });
    expect(setConnectionStatus).not.toHaveBeenCalled();
  });

  it('should keep the revoked status and schedule nothing when the bot does not start', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue({
      ...connection,
      status: 'TOKEN_REVOKED',
    });
    vi.mocked(connectProjectBot).mockRejectedValue(new Error('network'));
    expect(await replaceBotToken(project, token)).toBe('WEBHOOK_FAILED');
    expect(connections.update).toHaveBeenCalledExactlyOnceWith(10, {
      botToken: token,
      botName: me.first_name,
      botUsername: me.username,
    });
    expect(scheduleConnectionResend).not.toHaveBeenCalled();
    expect(recordProjectEvent).not.toHaveBeenCalled();
  });

  it('should give the bot, the group, who linked it and the bot rights without the token', async () => {
    vi.mocked(accountRepository.findById).mockResolvedValue({
      tgUserId: 555n,
      name: 'Иван',
      tgUsername: 'ivan',
    } as Awaited<ReturnType<typeof accountRepository.findById>>);
    vi.mocked(getProjectBot).mockReturnValue({ api: {} } as NonNullable<
      ReturnType<typeof getProjectBot>
    >);
    vi.mocked(checkProjectConnection).mockResolvedValue({ status: 'ACTIVE', chat: {} } as Awaited<
      ReturnType<typeof checkProjectConnection>
    >);
    const view = await getTelegramSettings(project);
    expect(view.bot).toEqual({
      name: 'Поддержка',
      username: 'support_bot',
      status: 'ACTIVE',
      statusChangedAt: time.toISOString(),
      connectedAt: time.toISOString(),
    });
    expect(view.group).toMatchObject({
      title: 'Поддержка сайта',
      linkedBy: { name: 'Иван', username: 'ivan' },
      rights: 'ok',
    });
    expect(JSON.stringify(view)).not.toMatch(/secret|token|webhook/i);
  });

  it('should give the rights as unknown when the bot is not running', async () => {
    expect((await getTelegramSettings(project)).group?.rights).toBeNull();
    expect(checkProjectConnection).not.toHaveBeenCalled();
  });

  it('should not ask Telegram about a revoked connection', async () => {
    vi.mocked(getProjectBot).mockReturnValue({ api: {} } as NonNullable<
      ReturnType<typeof getProjectBot>
    >);
    vi.mocked(connections.findByProjectId).mockResolvedValue({
      ...connection,
      status: 'TOKEN_REVOKED',
    });
    expect((await getTelegramSettings(project)).group).toMatchObject({
      rights: null,
      checkedAt: null,
    });
    expect(checkProjectConnection).not.toHaveBeenCalled();
  });

  it('should show the employee number when another person linked the group', async () => {
    vi.mocked(accountRepository.findById).mockResolvedValue(null);
    expect((await getTelegramSettings(project)).group?.linkedBy).toEqual({
      name: 'сотрудник (555)',
      username: null,
    });
  });

  it('should show no bot or group before connection', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue(null);
    expect(await getTelegramSettings(project)).toEqual({ bot: null, group: null });
  });

  it('should show no group before it is linked', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue({ ...connection, groupId: null });
    expect((await getTelegramSettings(project)).group).toBeNull();
    expect(checkProjectConnection).not.toHaveBeenCalled();
  });

  it('should preserve the lost group status when replacing an otherwise working token', async () => {
    vi.mocked(connections.findByProjectId).mockResolvedValue({
      ...connection,
      status: 'GROUP_LOST',
    });
    await replaceBotToken(project, token);
    expect(connections.update).toHaveBeenCalledExactlyOnceWith(10, {
      botToken: token,
      botName: 'Поддержка',
      botUsername: 'support_bot',
    });
    expect(scheduleConnectionResend).not.toHaveBeenCalled();
  });

  it.each([
    ['BOT_NOT_ADMIN', 'not-admin'],
    ['TOPICS_RIGHT_MISSING', 'no-topics-right'],
    ['TOPICS_DISABLED', 'no-topics-right'],
  ] as const)('should describe %s', async (refusal, rights) => {
    vi.mocked(getProjectBot).mockReturnValue({ api: {} } as NonNullable<
      ReturnType<typeof getProjectBot>
    >);
    vi.mocked(checkProjectConnection).mockResolvedValue({ status: 'GROUP_LOST', refusal });
    expect((await getTelegramSettings(project)).group?.rights).toBe(rights);
  });

  it.each([403, 500])('should tolerate inspection error %s', async (error_code) => {
    vi.mocked(getProjectBot).mockReturnValue({ api: {} } as NonNullable<
      ReturnType<typeof getProjectBot>
    >);
    vi.mocked(checkProjectConnection).mockRejectedValue({ error_code });
    expect((await getTelegramSettings(project)).group?.rights).toBe(
      error_code === 403 ? 'not-in-group' : null
    );
    if (error_code === 403) {
      expect(logger.warn).toHaveBeenCalled();
      expect(captureError).not.toHaveBeenCalled();
    } else {
      expect(captureError).toHaveBeenCalled();
    }
  });

  it('should check the connection and save the new status', async () => {
    vi.mocked(checkProjectConnection).mockResolvedValueOnce('GROUP_LOST' as never);
    await checkTelegramSettings(project);
    expect(setConnectionStatus).toHaveBeenCalledWith(10, 'GROUP_LOST', 'settings_check');
  });

  it('should leave status unchanged when the bot cannot be checked', async () => {
    const { checkProjectConnection: checkActualConnection } = await vi.importActual<
      typeof import('../connection-watch.service.js')
    >('../connection-watch.service.js');
    vi.mocked(getProjectBot).mockReturnValue(null);
    vi.mocked(checkProjectConnection).mockImplementation(checkActualConnection);
    expect((await checkTelegramSettings(project)).group?.rights).toBeNull();
    expect(setConnectionStatus).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
  });

  it('should report an unrelated connection error to Sentry', async () => {
    vi.mocked(checkProjectConnection).mockRejectedValue(new Error('Сеть недоступна'));
    expect((await checkTelegramSettings(project)).group?.rights).toBeNull();
    expect(setConnectionStatus).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(captureError).toHaveBeenCalled();
  });
});
