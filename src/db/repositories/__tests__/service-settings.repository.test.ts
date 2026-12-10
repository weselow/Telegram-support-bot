import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../client.js', () => ({
  prisma: {
    serviceSettings: {
      findUnique: vi.fn(),
    },
  },
}));

import { prisma } from '../../client.js';
import { serviceSettingsRepository } from '../service-settings.repository.js';

describe('service-settings.repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('get', () => {
    it('should read the single row of the service', async () => {
      const settings = {
        id: 1,
        texts: { welcome: 'Привет' },
        substitutions: { service: 'Помощь', help: 'помощь' },
        updatedAt: new Date('2026-12-10T12:00:00.000Z'),
      };
      vi.mocked(prisma.serviceSettings.findUnique).mockResolvedValue(settings);

      await expect(serviceSettingsRepository.get()).resolves.toEqual(settings);
      expect(prisma.serviceSettings.findUnique).toHaveBeenCalledWith({ where: { id: 1 } });
    });

    it('should return null when the row is missing', async () => {
      vi.mocked(prisma.serviceSettings.findUnique).mockResolvedValue(null);

      await expect(serviceSettingsRepository.get()).resolves.toBeNull();
    });
  });
});
