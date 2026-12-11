import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Project } from '../../../generated/prisma/client.js';

vi.mock('../../../db/client.js', () => ({ prisma: {} }));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));
vi.mock('../../../services/summary.service.js', () => ({ getSummary: vi.fn() }));
vi.mock('../../utils/admin-session.js', () => ({
  getAdminSession: () => ({ account: { id: 4 }, role: 'owner' }),
}));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { adminProjectRoutes } from '../admin/projects.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { getSummary } from '../../../services/summary.service.js';
import { captureError } from '../../../config/sentry.js';

describe('admin-summary', () => {
  let app: FastifyInstance;
  const project = { id: 10, accountId: 4, timezone: null } as Project;

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(id === 10 ? project : { ...project, id, accountId: 6 })
    );
    app = Fastify();
    await app.register(adminProjectRoutes);
    await app.ready();
  });
  afterEach(async () => { await app.close(); });

  it('should answer 404 for a project of another account by its direct address', async () => {
    const result = await app.inject('/api/admin/projects/20/summary?period=7d');
    expect(result.statusCode).toBe(404);
    expect(result.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } });
    expect(getSummary).not.toHaveBeenCalled();
  });

  it.each(['7d', '30d'])('should return the %s summary of the checked project', async (period) => {
    const data = { period, tickets: 0 } as Awaited<ReturnType<typeof getSummary>>;
    vi.mocked(getSummary).mockResolvedValue(data);
    const result = await app.inject(`/api/admin/projects/10/summary?period=${period}`);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ success: true, data });
    expect(getSummary).toHaveBeenCalledWith(project, period);
  });

  it.each(['period=1d', 'period=7d&period=30d', 'period='])('should reject invalid query %s', async (query) => {
    const result = await app.inject(`/api/admin/projects/10/summary?${query}`);
    expect(result.statusCode).toBe(400);
    expect(getSummary).not.toHaveBeenCalled();
  });

  it('should use 7 days when the period is omitted', async () => {
    await app.inject('/api/admin/projects/10/summary');
    expect(getSummary).toHaveBeenCalledWith(project, '7d');
  });

  it('should report a failed calculation and capture its cause', async () => {
    const error = new Error('База недоступна');
    vi.mocked(getSummary).mockRejectedValue(error);
    const result = await app.inject('/api/admin/projects/10/summary');
    expect(result.statusCode).toBe(500);
    expect(result.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(captureError).toHaveBeenCalledWith(error, expect.objectContaining({ projectId: 10 }));
  });
});
