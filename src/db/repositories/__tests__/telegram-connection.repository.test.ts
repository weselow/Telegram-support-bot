import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../client.js', () => ({
  prisma: {
    telegramConnection: {
      create: vi.fn(),
      update: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

import { prisma } from '../../client.js';
import { telegramConnectionRepository } from '../telegram-connection.repository.js';
import { decryptToken, encryptToken } from '../../../utils/token-crypto.js';

const TOKEN = '7123456789:AAHsecretsecretsecretsecretsecret';
const STORED_FORMAT = /^v1:/;

/** Аргумент первого вызова заглушки — то, что ушло бы в базу */
function firstCallData(mock: unknown): Record<string, unknown> {
  const calls = vi.mocked(mock as (arg: { data: Record<string, unknown> }) => unknown).mock.calls;
  return calls[0]?.[0].data ?? {};
}

describe('telegram-connection.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
      expect(decryptToken(String(data.botTokenEncrypted))).toBe(TOKEN);
      expect(data.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(data.groupLinkedAt).toBeInstanceOf(Date);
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
    });
  });

  describe('update', () => {
    it('should encrypt a new token and leave fields that were not given untouched', async () => {
      await telegramConnectionRepository.update(1, { botToken: TOKEN });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(Object.keys(data)).toEqual(['botTokenEncrypted']);
      expect(decryptToken(String(data.botTokenEncrypted))).toBe(TOKEN);
    });

    it('should stamp the status change and the group link', async () => {
      await telegramConnectionRepository.update(1, { status: 'ACTIVE', groupId: -100n });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(data.status).toBe('ACTIVE');
      expect(data.statusChangedAt).toBeInstanceOf(Date);
      expect(data.groupId).toBe(-100n);
      expect(data.groupLinkedAt).toBeInstanceOf(Date);
    });

    it('should clear the group link time when the group is unlinked', async () => {
      await telegramConnectionRepository.update(1, { groupId: null });

      const data = firstCallData(prisma.telegramConnection.update);
      expect(data).toEqual({ groupId: null, groupLinkedAt: null });
    });
  });

  describe('getBotToken', () => {
    it('should return the decrypted token', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        botTokenEncrypted: encryptToken(TOKEN),
      } as never);

      await expect(telegramConnectionRepository.getBotToken(1)).resolves.toBe(TOKEN);
    });

    it('should return null when the project has no connection', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue(null);

      await expect(telegramConnectionRepository.getBotToken(1)).resolves.toBeNull();
    });

    it('should throw instead of returning nothing when the token cannot be decrypted', async () => {
      vi.mocked(prisma.telegramConnection.findUnique).mockResolvedValue({
        botTokenEncrypted: encryptToken(TOKEN, Buffer.alloc(32, 9).toString('base64')),
      } as never);

      await expect(telegramConnectionRepository.getBotToken(1)).rejects.toThrow(
        'wrong key or damaged value'
      );
    });
  });
});
