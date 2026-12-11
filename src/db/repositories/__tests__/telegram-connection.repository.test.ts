import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../client.js', () => ({
  prisma: {
    telegramConnection: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

import { prisma } from '../../client.js';
import { telegramConnectionRepository } from '../telegram-connection.repository.js';
import { decryptToken, encryptToken } from '../../../utils/token-crypto.js';

const TOKEN = '7123456789:AAHsecretsecretsecretsecretsecret';
const STORED_FORMAT = /^v1:/;
const CONTEXT = 'telegram_connection:1';

/** Аргумент первого вызова заглушки — то, что ушло бы в базу */
function firstCallData(mock: unknown): Record<string, unknown> {
  const calls = vi.mocked(mock as (arg: { data: Record<string, unknown> }) => unknown).mock.calls;
  return calls[0]?.[0].data ?? {};
}

describe('telegram-connection.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['ACTIVE', 'GROUP_LOST', 'TOKEN_REVOKED'] as const)('should atomically change status to %s without recovering a revoked token', async (status) => {
    vi.mocked(prisma.telegramConnection.updateMany).mockResolvedValue({ count: 1 });
    expect(await telegramConnectionRepository.changeStatus(7, status)).toBe(true);
    expect(prisma.telegramConnection.updateMany).toHaveBeenCalledWith({
      where: { projectId: 7, status: { notIn: status === 'TOKEN_REVOKED' ? [status] : [status, 'TOKEN_REVOKED'] } },
      data: { status, statusChangedAt: expect.any(Date) },
    });
  });

  it('should leave the timestamp unchanged when the conditional update did not win', async () => {
    vi.mocked(prisma.telegramConnection.updateMany).mockResolvedValue({ count: 0 });
    expect(await telegramConnectionRepository.changeStatus(7, 'GROUP_LOST')).toBe(false);
    expect(prisma.telegramConnection.update).not.toHaveBeenCalled();
  });

  describe('create', () => {
    it('should store only the encrypted token and a random webhook secret', async () => {
      await telegramConnectionRepository.create({
        projectId: 1,
        botId: 7123456789n,
        botUsername: 'support_bot',
        botToken: TOKEN,
        groupId: -1001234567890n,
      });

      const data = firstCallData(prisma.telegramConnection.create);
      expect(
        JSON.stringify(data, (_key, value: unknown) =>
          typeof value === 'bigint' ? String(value) : value
        )
      ).not.toContain(TOKEN);
      expect(data.botTokenEncrypted).toMatch(STORED_FORMAT);
      expect(decryptToken(String(data.botTokenEncrypted), CONTEXT)).toBe(TOKEN);
      expect(data.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(data.groupLinkedAt).toBeInstanceOf(Date);
    });

    it('should bind the encrypted token to its project', async () => {
      await telegramConnectionRepository.create({
        projectId: 1,
        botId: 1n,
        botUsername: 'support_bot',
        botToken: TOKEN,
      });

      const stored = String(firstCallData(prisma.telegramConnection.create).botTokenEncrypted);
      expect(() => decryptToken(stored, 'telegram_connection:2')).toThrow(
        'wrong key or damaged value'
      );
    });

    it('should record who linked the group', async () => {
      await telegramConnectionRepository.create({
        projectId: 1,
        botId: 1n,
        botUsername: 'support_bot',
        botToken: TOKEN,
        groupId: -100n,
        groupLinkedByTgUserId: 555n,
      });

      expect(firstCallData(prisma.telegramConnection.create).groupLinkedByTgUserId).toBe(555n);
    });

    it('should leave the group link time empty when there is no group', async () => {
      await telegramConnectionRepository.create({
        projectId: 1,
        botId: 1n,
        botUsername: 'support_bot',
        botToken: TOKEN,
      });

      const data = firstCallData(prisma.telegramConnection.create);
      expect(data.groupId).toBeNull();
      expect(data.groupLinkedAt).toBeNull();
      expect(data.groupLinkedByTgUserId).toBeNull();
    });
  });

  describe('update', () => {
    it('should encrypt a new token and leave fields that were not given untouched', async () => {
      await telegramConnectionRepository.update(1, { botToken: TOKEN });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(Object.keys(data)).toEqual(['botTokenEncrypted']);
      expect(decryptToken(String(data.botTokenEncrypted), CONTEXT)).toBe(TOKEN);
    });

    it('should stamp the status change and the link of a new group with its author', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({ groupId: -1n } as never);

      await telegramConnectionRepository.update(1, {
        status: 'ACTIVE',
        groupId: -100n,
        groupLinkedByTgUserId: 555n,
      });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(data.status).toBe('ACTIVE');
      expect(data.statusChangedAt).toBeInstanceOf(Date);
      expect(data.groupId).toBe(-100n);
      expect(data.groupLinkedAt).toBeInstanceOf(Date);
      expect(data.groupLinkedByTgUserId).toBe(555n);
    });

    it('should forget the previous author when a new group is linked without one', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({ groupId: -1n } as never);

      await telegramConnectionRepository.update(1, { groupId: -100n });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(data.groupLinkedByTgUserId).toBeNull();
    });

    it('should not touch the link time and author when the group number is the same', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        groupId: -100n,
      } as never);

      await telegramConnectionRepository.update(1, {
        botToken: TOKEN,
        groupId: -100n,
        groupLinkedByTgUserId: 777n,
      });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(Object.keys(data)).toEqual(['botTokenEncrypted']);
    });

    it('should clear the group link time and author when the group is unlinked', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        groupId: -100n,
      } as never);

      await telegramConnectionRepository.update(1, { groupId: null });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(data).toEqual({ groupId: null, groupLinkedAt: null, groupLinkedByTgUserId: null });
    });
  });

  describe('getBotToken', () => {
    it('should return the decrypted token', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        botTokenEncrypted: encryptToken(TOKEN, CONTEXT),
      } as never);

      await expect(telegramConnectionRepository.getBotToken(1)).resolves.toBe(TOKEN);
    });

    it('should return null when the project has no connection', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue(null);

      await expect(telegramConnectionRepository.getBotToken(1)).resolves.toBeNull();
    });

    it('should throw instead of returning nothing when the token cannot be decrypted', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        botTokenEncrypted: encryptToken(TOKEN, CONTEXT, Buffer.alloc(32, 9).toString('base64')),
      } as never);

      await expect(telegramConnectionRepository.getBotToken(1)).rejects.toThrow(
        'wrong key or damaged value'
      );
    });
  });
});
