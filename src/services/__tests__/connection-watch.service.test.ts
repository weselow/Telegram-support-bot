import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, GrammyError } from 'grammy';
import {
  checkProjectConnection,
  isBotNotRunningError,
  setConnectionStatus,
} from '../connection-watch.service.js';
import { recordTelegramFailure } from '../project-event.service.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';
import { accountRepository } from '../../db/repositories/account.repository.js';
import { projectEventRepository } from '../../db/repositories/project-event.repository.js';
import { getProjectBot } from '../../bot/bot-registry.js';
import { getServiceBot } from '../../bot/service-bot.js';
import { logger } from '../../utils/logger.js';
import { scheduleConnectionResend } from '../../jobs/queues.js';

vi.mock('../../jobs/queues.js', () => ({ scheduleConnectionResend: vi.fn() }));
vi.mock('../../config/redis-client.js', () => {
  const redis = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
  };
  return { getRedisClient: () => redis };
});

vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { changeStatus: vi.fn(), findByProjectId: vi.fn() },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn().mockResolvedValue({ accountId: 11, name: 'Поддержка' }) },
}));
vi.mock('../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../db/repositories/project-event.repository.js', () => ({
  projectEventRepository: { record: vi.fn() },
}));
vi.mock('../../bot/bot-registry.js', () => ({ getProjectBot: vi.fn() }));
vi.mock('../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../config/env.js', () => ({ env: { SUPPORT_DOMAIN: 'support.example' } }));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const api = new Api('77:test');
const sendMessage = vi.fn();

describe('connection-watch.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(telegramConnectionRepository.changeStatus).mockResolvedValue(true);
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'ACTIVE',
      groupId: -1007n,
      botId: 77n,
    } as never);
    vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: 100n } as never);
    vi.mocked(getServiceBot).mockReturnValue({ api: { sendMessage } } as never);
    vi.mocked(getProjectBot).mockReturnValue({ api } as never);
    sendMessage.mockReset().mockResolvedValue({});
    vi.spyOn(api, 'getChat').mockResolvedValue({
      id: -1007,
      type: 'supergroup',
      title: 'Группа',
      is_forum: true,
    } as never);
    vi.spyOn(api, 'getChatMember').mockResolvedValue({
      status: 'administrator',
      can_manage_topics: true,
    } as never);
  });

  it('should notify the owner once for two failures in a row', async () => {
    vi.mocked(telegramConnectionRepository.changeStatus)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await Promise.all([
      recordTelegramFailure(7, { error_code: 403 }, 'group'),
      recordTelegramFailure(7, { error_code: 403 }, 'group'),
    ]);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith(
      '100',
      expect.stringContaining('https://support.example/admin/'),
      expect.anything(),
      expect.anything()
    );
    expect(projectEventRepository.record).toHaveBeenCalledTimes(2);
  });

  it('should write the failure event on every refusal, but only once per status change', async () => {
    vi.mocked(telegramConnectionRepository.changeStatus)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await recordTelegramFailure(7, { error_code: 403 }, 'group');
    await recordTelegramFailure(7, { error_code: 403 }, 'group');
    expect(projectEventRepository.record).toHaveBeenCalledTimes(2);
    expect(projectEventRepository.record).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ code: 'GROUP_ACCESS_LOST' })
    );
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it('should record TOKEN_REVOKED event and notify owner when getMe answers 401 at start', async () => {
    const error = new GrammyError(
      'Unauthorized',
      { ok: false, error_code: 401, description: 'Unauthorized' },
      'getMe',
      {}
    );
    await recordTelegramFailure(7, error, 'group');
    expect(telegramConnectionRepository.changeStatus).toHaveBeenCalledWith(7, 'TOKEN_REVOKED');
    expect(projectEventRepository.record).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ code: 'TOKEN_REVOKED' })
    );
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it('should set GROUP_LOST when the group was deleted (400 chat not found on send)', async () => {
    await recordTelegramFailure(
      7,
      { error_code: 400, description: 'Bad Request: chat not found' },
      'group'
    );
    expect(telegramConnectionRepository.changeStatus).toHaveBeenCalledWith(7, 'GROUP_LOST');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it('should not wait for the owner notification in the delivery path', async () => {
    sendMessage.mockReturnValue(new Promise(() => undefined));
    await expect(setConnectionStatus(7, 'GROUP_LOST', 'telegram_failure')).resolves.toBeUndefined();
  });

  it.each([401, 404])('should set TOKEN_REVOKED on %s from Telegram', async (error_code) => {
    await recordTelegramFailure(7, { error_code, description: 'synthetic-secret' }, 'visitor');
    expect(telegramConnectionRepository.changeStatus).toHaveBeenCalledWith(7, 'TOKEN_REVOKED');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(JSON.stringify(sendMessage.mock.calls)).not.toContain('synthetic-secret');
  });

  it('should record restoration and two notifications when the connection flaps', async () => {
    await setConnectionStatus(7, 'GROUP_LOST', 'my_chat_member');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await setConnectionStatus(7, 'ACTIVE', 'my_chat_member');
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(projectEventRepository.record).toHaveBeenLastCalledWith(
      7,
      expect.objectContaining({
        code: 'GROUP_ACCESS_RESTORED',
        severity: 'INFO',
        message: 'Бот снова видит группу поддержки.',
      })
    );
  });

  it('should not fail when the owner blocked the service bot', async () => {
    sendMessage.mockRejectedValue({ error_code: 403, description: 'synthetic-secret' });
    await expect(setConnectionStatus(7, 'GROUP_LOST', 'telegram_failure')).resolves.toBeUndefined();
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled());
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('synthetic-secret');
  });

  it.each(['no_owner_id', 'service_bot_stopped'])(
    'should warn and skip notification: %s',
    async (reason) => {
      if (reason === 'no_owner_id')
        vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: null } as never);
      else vi.mocked(getServiceBot).mockReturnValue(null);
      await setConnectionStatus(7, 'GROUP_LOST', 'my_chat_member');
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled());
      expect(sendMessage).not.toHaveBeenCalled();
      expect(projectEventRepository.record).toHaveBeenCalledTimes(1);
    }
  );

  it('should not change status for visitor 403, rate limits or migration', async () => {
    await recordTelegramFailure(7, { error_code: 403 }, 'visitor');
    await recordTelegramFailure(7, { error_code: 429 }, 'group');
    await recordTelegramFailure(
      7,
      { error_code: 400, parameters: { migrate_to_chat_id: -1008 } },
      'group'
    );
    expect(telegramConnectionRepository.changeStatus).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('should preserve the delivery error when the status database is unavailable', async () => {
    vi.mocked(telegramConnectionRepository.changeStatus).mockRejectedValueOnce(
      new Error('База недоступна')
    );
    await expect(recordTelegramFailure(7, { error_code: 403 }, 'group')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('should not notify or write an event when the status did not change', async () => {
    vi.mocked(telegramConnectionRepository.changeStatus).mockResolvedValueOnce(false);
    await setConnectionStatus(7, 'ACTIVE', 'my_chat_member');
    expect(projectEventRepository.record).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('should enqueue the original break time once for two restore events', async () => {
    const brokenAt = new Date('2026-12-11T10:00:00Z');
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'GROUP_LOST',
      statusChangedAt: brokenAt,
    } as never);
    vi.mocked(telegramConnectionRepository.changeStatus)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await setConnectionStatus(7, 'ACTIVE', 'my_chat_member');
    await setConnectionStatus(7, 'ACTIVE', 'my_chat_member');

    expect(scheduleConnectionResend).toHaveBeenCalledExactlyOnceWith(7, brokenAt);
    expect(telegramConnectionRepository.findByProjectId.mock.invocationCallOrder[0]).toBeLessThan(
      telegramConnectionRepository.changeStatus.mock.invocationCallOrder[0]!
    );
  });

  it('should not guess a break time when the saved timestamp is missing', async () => {
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
      status: 'GROUP_LOST',
      statusChangedAt: null,
    } as never);
    await setConnectionStatus(7, 'ACTIVE', 'my_chat_member');
    expect(scheduleConnectionResend).not.toHaveBeenCalled();
  });

  describe('checkProjectConnection', () => {
    it('should return ACTIVE without changing state', async () => {
      expect(await checkProjectConnection(7)).toBe('ACTIVE');
      expect(api.getChat).toHaveBeenCalledWith(-1007, expect.anything());
      expect(api.getChatMember).toHaveBeenCalledWith(-1007, 77, expect.anything());
      expect(telegramConnectionRepository.changeStatus).not.toHaveBeenCalled();
    });

    it.each([
      { status: 'left' },
      { status: 'kicked' },
      { status: 'member' },
      { status: 'administrator', can_manage_topics: false },
    ])('should return GROUP_LOST for missing rights: %s', async (member) => {
      vi.mocked(api.getChatMember).mockResolvedValue(member as never);
      expect(await checkProjectConnection(7)).toBe('GROUP_LOST');
    });

    it.each([
      { id: -1007, type: 'supergroup', title: 'Группа', is_forum: false },
      { id: -1007, type: 'group', title: 'Группа' },
    ])('should return GROUP_LOST when the group cannot host topics: %s', async (chat) => {
      vi.mocked(api.getChat).mockResolvedValue(chat as never);
      expect(await checkProjectConnection(7)).toBe('GROUP_LOST');
    });

    it('should accept the group creator', async () => {
      vi.mocked(api.getChatMember).mockResolvedValue({ status: 'creator' } as never);
      expect(await checkProjectConnection(7)).toBe('ACTIVE');
    });

    it('should return GROUP_LOST for an unlinked group', async () => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        status: 'ACTIVE',
        groupId: null,
      } as never);
      expect(await checkProjectConnection(7)).toBe('GROUP_LOST');
      expect(api.getChat).not.toHaveBeenCalled();
    });

    it('should not call a stopped bot or treat it as revoked', async () => {
      vi.mocked(getProjectBot).mockReturnValue(null);
      const error = await checkProjectConnection(7).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect(isBotNotRunningError(error)).toBe(true);
      expect(api.getChat).not.toHaveBeenCalled();
      expect(telegramConnectionRepository.changeStatus).not.toHaveBeenCalled();
    });

    it.each([new Error('Сеть недоступна'), null, undefined, { message: 'Ошибка' }, 'Ошибка'])(
      'should not recognize an unrelated error as a stopped bot: %s',
      (error) => {
        expect(isBotNotRunningError(error)).toBe(false);
      }
    );

    it.each([401, 404, 403, 400])('should classify getChat error %s', async (error_code) => {
      vi.mocked(api.getChat).mockRejectedValue({
        error_code,
        description: 'Bad Request: chat not found',
      });
      expect(await checkProjectConnection(7)).toBe(
        error_code === 401 || error_code === 404 ? 'TOKEN_REVOKED' : 'GROUP_LOST'
      );
    });

    it.each([403, 400])(
      'should return GROUP_LOST on getChat %s without a probe',
      async (error_code) => {
        vi.mocked(api.getChat).mockRejectedValue({
          error_code,
          description: 'Bad Request: chat not found',
        });
        expect(await checkProjectConnection(7)).toBe('GROUP_LOST');
      }
    );

    it('should rethrow 403 for the wizard probe as before', async () => {
      vi.mocked(api.getChat).mockRejectedValue({
        error_code: 403,
        description: 'Forbidden: bot was kicked',
      });
      await expect(
        checkProjectConnection(7, { api, chatId: -1007, botId: 77 })
      ).rejects.toMatchObject({
        error_code: 403,
      });
    });

    it('should report chat not found as GROUP_MIGRATED for the wizard probe', async () => {
      vi.mocked(api.getChat).mockRejectedValue({
        error_code: 400,
        description: 'Bad Request: chat not found',
      });
      expect(await checkProjectConnection(7, { api, chatId: -1007, botId: 77 })).toMatchObject({
        status: 'GROUP_LOST',
        refusal: 'GROUP_MIGRATED',
      });
    });

    it('should classify getChatMember 401 as TOKEN_REVOKED', async () => {
      vi.mocked(api.getChatMember).mockRejectedValue({ error_code: 401 });
      expect(await checkProjectConnection(7)).toBe('TOKEN_REVOKED');
    });

    it('should not recover a revoked token on a membership event or probe', async () => {
      vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({
        status: 'TOKEN_REVOKED',
        groupId: -1007n,
        botId: 77n,
      } as never);
      expect(await checkProjectConnection(7)).toBe('TOKEN_REVOKED');
      expect(api.getChat).not.toHaveBeenCalled();
    });

    it.each([
      { error_code: 500 },
      new Error('Сеть недоступна'),
      { error_code: 400, parameters: { migrate_to_chat_id: -1008 } },
    ])('should not turn a temporary failure or migration into lost access: %s', async (error) => {
      vi.mocked(api.getChat).mockRejectedValue(error);
      await expect(checkProjectConnection(7)).rejects.toBeDefined();
      expect(telegramConnectionRepository.changeStatus).not.toHaveBeenCalled();
    });
  });
});
