import type { ProjectDomain } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';
import { toProjectDomain } from '../../utils/domain.js';

/**
 * Домен в том виде, в каком он хранится и приходит в заголовке Origin: имя узла
 * в нижнем регистре, кириллица — в punycode. Пустая строка и * доменом не
 * являются — запись такого значения была бы молчаливой ошибкой настройки.
 */
function toStoredDomain(domain: string): string {
  const stored = toProjectDomain(domain);
  if (stored === null) {
    throw new Error(`Not a domain: "${domain}"`);
  }
  return stored;
}

export const projectDomainRepository = {
  async findByProjectId(projectId: number): Promise<ProjectDomain[]> {
    return prisma.projectDomain.findMany({
      where: { projectId },
      orderBy: [{ position: 'asc' }, { domain: 'asc' }],
    });
  },

  async findByProjectAndDomain(projectId: number, domain: string): Promise<ProjectDomain | null> {
    return prisma.projectDomain.findUnique({
      where: { projectId_domain: { projectId, domain: toStoredDomain(domain) } },
    });
  },

  /** Все проекты, у которых записан этот домен */
  async findByDomain(domain: string): Promise<ProjectDomain[]> {
    return prisma.projectDomain.findMany({
      where: { domain: toStoredDomain(domain) },
      orderBy: { projectId: 'asc' },
    });
  },

  /**
   * Добавить домен в конец списка; уже записанный не дублируется и не
   * сдвигается, возвращается имеющаяся запись
   */
  async add(projectId: number, domain: string): Promise<ProjectDomain> {
    const stored = toStoredDomain(domain);
    const last = await prisma.projectDomain.aggregate({
      where: { projectId },
      _max: { position: true },
    });
    return prisma.projectDomain.upsert({
      where: { projectId_domain: { projectId, domain: stored } },
      create: { projectId, domain: stored, position: (last._max.position ?? -1) + 1 },
      update: {},
    });
  },

  /** true — домен был и удалён, false — его не было */
  async remove(projectId: number, domain: string): Promise<boolean> {
    const result = await prisma.projectDomain.deleteMany({
      where: { projectId, domain: toStoredDomain(domain) },
    });
    return result.count > 0;
  },
};
