import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../client.js';
import { webLinkTokenRepository } from '../web-link-token.repository.js';

vi.mock('../../client.js', () => ({ prisma: { webLinkToken: { updateMany: vi.fn() } } }));

describe('web-link-token.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('consume', () => {
    it('should consume only an unused and unexpired token in one update', async () => {
      vi.mocked(prisma.webLinkToken.updateMany).mockResolvedValue({ count: 1 });

      expect(await webLinkTokenRepository.consume('token-1')).toBe(true);
      expect(prisma.webLinkToken.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: {
          id: 'token-1',
          usedAt: null,
          expiresAt: { gt: new Date('2026-12-12T10:00:00Z') },
        },
        data: { usedAt: new Date('2026-12-12T10:00:00Z') },
      });
    });

    it('should return false when no token was consumed', async () => {
      vi.mocked(prisma.webLinkToken.updateMany).mockResolvedValue({ count: 0 });

      expect(await webLinkTokenRepository.consume('token-1')).toBe(false);
    });
  });
});
