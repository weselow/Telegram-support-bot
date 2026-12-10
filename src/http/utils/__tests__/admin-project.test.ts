import { describe, it, expect, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';

vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));
vi.mock('../../../db/repositories/account.repository.js', () => ({ accountRepository: {} }));
vi.mock('../../../services/admin-session.service.js', () => ({ ADMIN_SESSION_TTL_SECONDS: 60 }));
vi.mock('../../../config/env.js', () => ({ env: { SERVICE_OWNER_TG_IDS: [] } }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { getAdminProject, parseProjectId } from '../admin-project.js';

describe('admin-project', () => {
  describe('parseProjectId', () => {
    it.each([
      ['1', 1],
      ['42', 42],
      ['2147483647', 2147483647],
    ])('should read %s as %d', (value, expected) => {
      expect(parseProjectId(value)).toBe(expected);
    });

    it.each(['', '0', '007', '-3', '2.5', ' 4', 'abc', '2147483648', undefined, 5])(
      'should refuse %o',
      (value) => {
        expect(parseProjectId(value)).toBeNull();
      }
    );
  });

  describe('getAdminProject', () => {
    it('should throw when the route is registered without requireAdminProject', () => {
      const request = { adminProject: null } as unknown as FastifyRequest;

      expect(() => getAdminProject(request)).toThrow('without requireAdminProject');
    });
  });
});
