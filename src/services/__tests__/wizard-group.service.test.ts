import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GrammyError, type Api } from 'grammy';
import {
  checkGroupLink, connectGroupByCode, issueGroupCode, retryGroupCheck, getRelinkState, cancelGroupRelink,
} from '../wizard-group.service.js';
import { getProjectBot, setProjectGroup } from '../../bot/bot-registry.js';
import { cancelAllSlaTimers } from '../sla.service.js';
import { cancelAutocloseTimer } from '../autoclose.service.js';
import { setConnectionStatus } from '../connection-watch.service.js';

vi.mock('../sla.service.js', () => ({ cancelAllSlaTimers: vi.fn() }));
vi.mock('../autoclose.service.js', () => ({ cancelAutocloseTimer: vi.fn() }));
vi.mock('../connection-watch.service.js', async (original) => ({
  ...(await original<typeof import('../connection-watch.service.js')>()), setConnectionStatus: vi.fn(),
}));

vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: {
    findByLinkCode: vi.fn(), findByProjectId: vi.fn(), findByGroupId: vi.fn(),
    setLinkCode: vi.fn(), clearLinkCode: vi.fn(), update: vi.fn(), relinkGroup: vi.fn(),
  },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), updateWizardSteps: vi.fn() },
}));
vi.mock('../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../bot/bot-registry.js', () => ({
  setProjectGroup: vi.fn(), getProjectBot: vi.fn(),
}));
vi.mock('../../config/redis-client.js', () => ({
  getRedisClient: vi.fn(() => ({ set: vi.fn(), get: vi.fn().mockResolvedValue(null), del: vi.fn() })),
}));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CHAT_ID = -1001234567890;
const PROJECT = { id: 7, accountId: 11, wizardSteps: {} };
const CONNECTION = { projectId: 7, groupId: null, linkCode: 'ABCDEFGH', linkCodeExpiresAt: new Date(Date.now() + 60_000) };
const api = {
  getChat: vi.fn(), getChatMember: vi.fn(),
} as unknown as Api;

describe('wizard-group.service', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getRedisClient } = await import('../../config/redis-client.js');
    vi.mocked(getRedisClient).mockReturnValue({ set: vi.fn(), get: vi.fn().mockResolvedValue(null), del: vi.fn() } as never);
    const { accountRepository } = await import('../../db/repositories/account.repository.js');
    const { projectRepository } = await import('../../db/repositories/project.repository.js');
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: 100n } as never);
    vi.mocked(projectRepository.findById).mockResolvedValue(PROJECT as never);
    vi.mocked(projectRepository.updateWizardSteps).mockResolvedValue(PROJECT as never);
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(CONNECTION as never);
    vi.mocked(telegramConnectionRepository.findByGroupId).mockResolvedValue(null);
    vi.mocked(telegramConnectionRepository.update).mockResolvedValue(CONNECTION as never);
    vi.mocked(telegramConnectionRepository.relinkGroup).mockResolvedValue({ topics: [], previousStatus: 'ACTIVE' });
    vi.mocked(api.getChat).mockResolvedValue({ id: CHAT_ID, type: 'supergroup', title: 'Поддержка', is_forum: true } as never);
    vi.mocked(api.getChatMember).mockResolvedValue({ status: 'administrator', can_manage_topics: true } as never);
  });

  it.each([
    ['group', false, 'administrator', true, 100, 'BASIC_GROUP'],
    ['supergroup', false, 'administrator', true, 100, 'TOPICS_DISABLED'],
    ['supergroup', true, 'member', false, 100, 'BOT_NOT_ADMIN'],
    ['supergroup', true, 'administrator', false, 100, 'TOPICS_RIGHT_MISSING'],
    ['supergroup', true, 'administrator', true, 101, 'OTHER_PERSON'],
  ] as const)('should refuse %s/%s/%s/%s/from %s with %s', async (type, forum, status, right, fromId, refusal) => {
    vi.mocked(api.getChat).mockResolvedValue({ id: CHAT_ID, type: 'supergroup', title: 'Поддержка', is_forum: forum } as never);
    vi.mocked(api.getChatMember).mockResolvedValue({ status, can_manage_topics: right } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: type, fromId, api, botId: 77 })).toBe(refusal);
  });

  it('should refuse a basic group found by getChat when the command type is unknown', async () => {
    vi.mocked(api.getChat).mockResolvedValue({ id: CHAT_ID, type: 'group', title: 'Поддержка' } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('BASIC_GROUP');
  });

  it('should refuse a group already linked to another project', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByGroupId).mockResolvedValue({ projectId: 8 } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_TAKEN');
  });

  it('should refuse a group claimed during the database write', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.relinkGroup).mockRejectedValueOnce({ code: 'P2002' });
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_TAKEN');
  });

  it('should treat an account without a Telegram user id as another person', async () => {
    const { accountRepository } = await import('../../db/repositories/account.repository.js');
    vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: null } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('OTHER_PERSON');
  });

  const command = { code: 'ABCDEFGH', projectId: 7, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, botId: 77, api };

  it('should issue a code for another group while the old group stays linked', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n } as never);
    expect(await issueGroupCode(7, { relink: true })).toMatchObject({ code: expect.any(String) });
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.relinkGroup).not.toHaveBeenCalled();
  });

  it('should give the pending relink even while a group is linked', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    const { getRedisClient } = await import('../../config/redis-client.js');
    vi.mocked(getRedisClient().get).mockResolvedValue(null);
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n } as never);
    expect(await getRelinkState(7)).toEqual({ code: CONNECTION.linkCode, expiresAt: CONNECTION.linkCodeExpiresAt.toISOString(), error: null });
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, linkCode: null } as never);
    expect(await getRelinkState(7)).toBeNull();
  });

  it('should cancel the code and keep the old group', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    const { getRedisClient } = await import('../../config/redis-client.js');
    await cancelGroupRelink(7);
    expect(repo.clearLinkCode).toHaveBeenCalledWith(7);
    expect(getRedisClient().del).toHaveBeenCalledWith('wizard:group:outcome:7');
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.relinkGroup).not.toHaveBeenCalled();
  });

  it('should keep the relink code and expiry and warn when Redis is unavailable', async () => {
    const { getRedisClient } = await import('../../config/redis-client.js');
    const { logger } = await import('../../utils/logger.js');
    vi.mocked(getRedisClient().get).mockRejectedValue(new Error('Redis unavailable'));
    await expect(getRelinkState(7)).resolves.toEqual({
      code: CONNECTION.linkCode,
      expiresAt: CONNECTION.linkCodeExpiresAt.toISOString(),
      error: null,
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ projectId: 7 }), expect.any(String));
  });

  it('should link another group, update the running bot, clear topics and cancel old timers', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n, status: 'GROUP_LOST' } as never);
    vi.mocked(repo.findByLinkCode).mockResolvedValue(CONNECTION as never);
    vi.mocked(repo.relinkGroup).mockResolvedValue({ topics: [{ id: 'visitor-1', topicId: 42 }, { id: 'visitor-2', topicId: 43 }], previousStatus: 'GROUP_LOST' });
    expect(await connectGroupByCode(command)).toBe('LINKED');
    expect(setProjectGroup).toHaveBeenCalledWith(7, CHAT_ID);
    expect(repo.relinkGroup).toHaveBeenCalledWith(7, { groupId: BigInt(CHAT_ID), groupTitle: 'Поддержка', groupLinkedByTgUserId: 100n });
    expect(vi.mocked(repo.relinkGroup).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(setProjectGroup).mock.invocationCallOrder[0]!);
    expect(vi.mocked(setProjectGroup).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(cancelAllSlaTimers).mock.invocationCallOrder[0]!);
    expect(cancelAllSlaTimers).toHaveBeenCalledWith('visitor-1', 42);
    expect(cancelAutocloseTimer).toHaveBeenCalledWith('visitor-1', 42);
    expect(cancelAllSlaTimers).toHaveBeenCalledWith('visitor-2', 43);
    expect(cancelAutocloseTimer).toHaveBeenCalledWith('visitor-2', 43);
    expect(setConnectionStatus).toHaveBeenCalledWith(7, 'ACTIVE', 'group_relinked');
  });

  it('should keep topics and timers when the code comes from the same group', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: BigInt(CHAT_ID) } as never);
    await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 });
    expect(cancelAllSlaTimers).not.toHaveBeenCalled();
    expect(cancelAutocloseTimer).not.toHaveBeenCalled();
  });

  it('should keep the registry and timers unchanged when the relink transaction fails and leave the code for retry', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n, groupTitle: 'Старая', groupLinkedByTgUserId: 100n } as never);
    vi.mocked(repo.relinkGroup).mockRejectedValueOnce(new Error('База недоступна'));
    await expect(checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).rejects.toThrow('База недоступна');
    expect(repo.update).not.toHaveBeenCalled();
    expect(setProjectGroup).not.toHaveBeenCalled();
    expect(cancelAllSlaTimers).not.toHaveBeenCalled();
    expect(cancelAutocloseTimer).not.toHaveBeenCalled();
    expect(repo.clearLinkCode).not.toHaveBeenCalled();
  });

  it('should keep the old topics, timers and registry when another project owns the new group', async () => {
    const { telegramConnectionRepository: repo } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(repo.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n } as never);
    vi.mocked(repo.findByGroupId).mockResolvedValue({ projectId: 8 } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_TAKEN');
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.relinkGroup).not.toHaveBeenCalled();
    expect(cancelAllSlaTimers).not.toHaveBeenCalled();
    expect(setProjectGroup).not.toHaveBeenCalled();
  });

  it('should report an expired code', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue({ ...CONNECTION, linkCodeExpiresAt: new Date(Date.now() - 1) } as never);
    expect(await connectGroupByCode(command)).toBe('EXPIRED');
  });

  it('should report an unknown code and not link anything', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue(null);
    expect(await connectGroupByCode(command)).toBe('INVALID_CODE');
    expect(telegramConnectionRepository.update).not.toHaveBeenCalled();
  });

  it('should not link a group with the code of another project', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue({ ...CONNECTION, projectId: 8 } as never);
    expect(await connectGroupByCode(command)).toBe('INVALID_CODE');
    expect(telegramConnectionRepository.update).not.toHaveBeenCalled();
    expect(setProjectGroup).not.toHaveBeenCalled();
  });

  it('should link the group when the right code comes from the right person', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue(CONNECTION as never);
    expect(await connectGroupByCode(command)).toBe('LINKED');
    expect(telegramConnectionRepository.relinkGroup).toHaveBeenCalledWith(7, expect.objectContaining({ groupId: BigInt(CHAT_ID) }));
  });

  it('should report a refusal of the checks', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue(CONNECTION as never);
    expect(await connectGroupByCode({ ...command, fromId: 101 })).toBe('REFUSED');
  });

  it('should refuse a new code when the group is already linked', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue({ ...CONNECTION, groupId: -100n } as never);
    expect(await issueGroupCode(7)).toBe('ALREADY_LINKED');
    expect(telegramConnectionRepository.setLinkCode).not.toHaveBeenCalled();
  });

  it('should say the group became a supergroup when Telegram reports the move', async () => {
    const error = new GrammyError('x', { ok: false, error_code: 400, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1009 } }, 'getChat', {});
    vi.mocked(api.getChat).mockRejectedValue(error);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_MIGRATED');
  });

  it('should keep the saved link and log when steps after the write fail', async () => {
    const { projectRepository } = await import('../../db/repositories/project.repository.js');
    const { logger } = await import('../../utils/logger.js');
    const { captureError } = await import('../../config/sentry.js');
    vi.mocked(projectRepository.updateWizardSteps).mockRejectedValue(new Error('db down'));
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBeNull();
    expect(setProjectGroup).toHaveBeenCalledWith(7, CHAT_ID);
    expect(logger.error).toHaveBeenCalled();
    expect(captureError).toHaveBeenCalled();
  });

  it('should update the running bot before any other step after the write', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 });
    const update = vi.mocked(telegramConnectionRepository.relinkGroup).mock.invocationCallOrder[0] ?? 0;
    const registry = vi.mocked(setProjectGroup).mock.invocationCallOrder[0] ?? 0;
    const clear = vi.mocked(telegramConnectionRepository.clearLinkCode).mock.invocationCallOrder[0] ?? 0;
    expect(update).toBeLessThan(registry);
    expect(registry).toBeLessThan(clear);
  });

  it('should replace the code with an eight-character code valid for 15 minutes', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    const issued = await issueGroupCode(7);
    expect(issued.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);
    expect(issued.expiresAt.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(telegramConnectionRepository.setLinkCode).toHaveBeenCalledWith(7, issued.code, issued.expiresAt);
  });

  it('should link the group, clear the code, mark the step and update the running bot', async () => {
    const { telegramConnectionRepository } = await import('../../db/repositories/telegram-connection.repository.js');
    const { projectRepository } = await import('../../db/repositories/project.repository.js');
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBeNull();
    expect(telegramConnectionRepository.relinkGroup).toHaveBeenCalledWith(7, expect.objectContaining({ groupId: BigInt(CHAT_ID), groupLinkedByTgUserId: 100n }));
    expect(telegramConnectionRepository.clearLinkCode).toHaveBeenCalledWith(7);
    expect(projectRepository.updateWizardSteps).toHaveBeenCalledWith(7, expect.objectContaining({ group: expect.any(String) }));
    expect(setProjectGroup).toHaveBeenCalledWith(7, CHAT_ID);
  });

  it('should keep a 403 from getChat as an error when retrying the check', async () => {
    const { getRedisClient } = await import('../../config/redis-client.js');
    vi.mocked(getRedisClient).mockReturnValue({
      get: vi.fn().mockResolvedValue(JSON.stringify({ code: 'BOT_NOT_ADMIN', chatId: CHAT_ID, fromId: 100, at: new Date().toISOString() })),
      set: vi.fn(), del: vi.fn(),
    } as never);
    vi.mocked(getProjectBot).mockReturnValue({ api, botInfo: { id: 77 } } as never);
    vi.mocked(api.getChat).mockRejectedValue({ error_code: 403, description: 'Forbidden: bot was kicked' });
    await expect(retryGroupCheck(PROJECT as never)).rejects.toMatchObject({ error_code: 403 });
  });

  it('should retry the saved check using the running project bot', async () => {
    const { getRedisClient } = await import('../../config/redis-client.js');
    vi.mocked(getRedisClient).mockReturnValue({
      get: vi.fn().mockResolvedValue(JSON.stringify({ code: 'TOPICS_DISABLED', chatId: CHAT_ID, fromId: 100, at: new Date().toISOString() })),
      set: vi.fn(), del: vi.fn(),
    } as never);
    vi.mocked(getProjectBot).mockReturnValue({ api, botInfo: { id: 77 } } as never);
    expect(await retryGroupCheck(PROJECT as never)).toBeNull();
    expect(api.getChat).toHaveBeenCalledWith(CHAT_ID, expect.anything());
  });
});
