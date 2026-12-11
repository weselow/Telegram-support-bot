import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api } from 'grammy';
import { checkGroupLink, connectHandler, issueGroupCode, retryGroupCheck } from '../connect.js';
import type { BotContext } from '../../context.js';

vi.mock('../../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: {
    findByLinkCode: vi.fn(), findByProjectId: vi.fn(), findByGroupId: vi.fn(),
    setLinkCode: vi.fn(), clearLinkCode: vi.fn(), update: vi.fn(),
  },
}));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), updateWizardSteps: vi.fn() },
}));
vi.mock('../../../db/repositories/account.repository.js', () => ({
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../../bot/bot-registry.js', () => ({ setProjectGroup: vi.fn(), getProjectBot: vi.fn() }));
vi.mock('../../../config/redis-client.js', () => ({
  getRedisClient: vi.fn(() => ({ set: vi.fn(), get: vi.fn().mockResolvedValue(null), del: vi.fn() })),
}));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CHAT_ID = -1001234567890;
const PROJECT = { id: 7, accountId: 11, wizardSteps: {} };
const CONNECTION = { projectId: 7, groupId: null, linkCode: 'ABCDEFGH', linkCodeExpiresAt: new Date(Date.now() + 60_000) };
const api = {
  getChat: vi.fn(), getChatMember: vi.fn(),
} as unknown as Api;

describe('connect', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { accountRepository } = await import('../../../db/repositories/account.repository.js');
    const { projectRepository } = await import('../../../db/repositories/project.repository.js');
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: 100n } as never);
    vi.mocked(projectRepository.findById).mockResolvedValue(PROJECT as never);
    vi.mocked(projectRepository.updateWizardSteps).mockResolvedValue(PROJECT as never);
    vi.mocked(telegramConnectionRepository.findByProjectId).mockResolvedValue(CONNECTION as never);
    vi.mocked(telegramConnectionRepository.findByGroupId).mockResolvedValue(null);
    vi.mocked(telegramConnectionRepository.update).mockResolvedValue(CONNECTION as never);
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

  it('should refuse a group already linked to another project', async () => {
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByGroupId).mockResolvedValue({ projectId: 8 } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_TAKEN');
  });

  it('should refuse a group claimed during the database write', async () => {
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.update).mockRejectedValue({ code: 'P2002' });
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('GROUP_TAKEN');
  });

  it('should treat an account without a Telegram user id as another person', async () => {
    const { accountRepository } = await import('../../../db/repositories/account.repository.js');
    vi.mocked(accountRepository.findById).mockResolvedValue({ tgUserId: null } as never);
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBe('OTHER_PERSON');
  });

  it('should reject an expired code in the group with one line', async () => {
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    vi.mocked(telegramConnectionRepository.findByLinkCode).mockResolvedValue({ ...CONNECTION, linkCodeExpiresAt: new Date(Date.now() - 1) } as never);
    const reply = vi.fn();
    await connectHandler({ message: { text: '/connect ABCDEFGH' }, chat: { id: CHAT_ID, type: 'supergroup' }, from: { id: 100 }, reply, api, me: { id: 77 }, project: { projectId: 7 } } as unknown as BotContext);
    expect(reply).toHaveBeenCalledWith('Код устарел. Получите новый код в кабинете.');
  });

  it('should replace the code with an eight-character code valid for 15 minutes', async () => {
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    const issued = await issueGroupCode(7);
    expect(issued.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);
    expect(issued.expiresAt.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(telegramConnectionRepository.setLinkCode).toHaveBeenCalledWith(7, issued.code, issued.expiresAt);
  });

  it('should link the group, clear the code, mark the step and update the running bot', async () => {
    const { telegramConnectionRepository } = await import('../../../db/repositories/telegram-connection.repository.js');
    const { projectRepository } = await import('../../../db/repositories/project.repository.js');
    const { setProjectGroup } = await import('../../../bot/bot-registry.js');
    expect(await checkGroupLink({ project: PROJECT as never, chatId: CHAT_ID, chatType: 'supergroup', fromId: 100, api, botId: 77 })).toBeNull();
    expect(telegramConnectionRepository.update).toHaveBeenCalledWith(7, expect.objectContaining({ groupId: BigInt(CHAT_ID), groupLinkedByTgUserId: 100n }));
    expect(telegramConnectionRepository.clearLinkCode).toHaveBeenCalledWith(7);
    expect(projectRepository.updateWizardSteps).toHaveBeenCalledWith(7, expect.objectContaining({ group: expect.any(String) }));
    expect(setProjectGroup).toHaveBeenCalledWith(7, CHAT_ID);
  });

  it('should retry the saved check using the running project bot', async () => {
    const { getRedisClient } = await import('../../../config/redis-client.js');
    const { getProjectBot } = await import('../../../bot/bot-registry.js');
    vi.mocked(getRedisClient).mockReturnValue({
      get: vi.fn().mockResolvedValue(JSON.stringify({ code: 'TOPICS_DISABLED', chatId: CHAT_ID, fromId: 100, at: new Date().toISOString() })),
      set: vi.fn(), del: vi.fn(),
    } as never);
    vi.mocked(getProjectBot).mockReturnValue({ api, botInfo: { id: 77 } } as never);
    expect(await retryGroupCheck(PROJECT as never)).toBeNull();
    expect(api.getChat).toHaveBeenCalledWith(CHAT_ID);
  });
});
