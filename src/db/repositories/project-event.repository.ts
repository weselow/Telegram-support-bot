import type { ProjectEventKind, ProjectEventSeverity } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

export interface ProjectEventData {
  kind: ProjectEventKind;
  severity: ProjectEventSeverity;
  code: string;
  message: string;
  userId?: string;
}

export const projectEventRepository = {
  async record(projectId: number, data: ProjectEventData, now = new Date()): Promise<void> {
    const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
    await prisma.$transaction(async (tx) => {
      const previous = await tx.projectEvent.findFirst({
        where: { projectId, code: data.code, lastOccurredAt: { gte: windowStart } },
        orderBy: { lastOccurredAt: 'desc' },
      });
      if (previous) {
        await tx.projectEvent.update({
          where: { id: previous.id },
          data: { repeatCount: { increment: 1 }, lastOccurredAt: now },
        });
      } else {
        await tx.projectEvent.create({ data: { projectId, ...data, lastOccurredAt: now } });
      }
    });
  },

  async deleteOlderThan(cutoff: Date): Promise<number> {
    const result = await prisma.projectEvent.deleteMany({ where: { lastOccurredAt: { lt: cutoff } } });
    return result.count;
  },
};
