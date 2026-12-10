import type { ProjectDomain } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';
import { normalizeDomain } from '../../utils/domain.js';

/**
 * Домен в том виде, в каком он хранится и приходит в заголовке Origin: имя узла
 * в нижнем регистре, кириллица — в punycode. Пустая строка и * доменом не
 * являются — запись такого значения была бы молчаливой ошибкой настройки.
 */
function toStoredDomain(domain: string): string {
  const normalized = normalizeDomain(domain);
  if (!normalized || normalized === '*') {
    throw new Error(`Not a domain: "${domain}"`);
  }
  return normalized;
}

export const projectDomainRepository = {
  async findByProjectId(projectId: number): Promise<ProjectDomain[]> {
    return prisma.projectDomain.findMany({ where: { projectId }, orderBy: { domain: 'asc' } });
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

  /** Добавить домен; уже записанный не дублируется, возвращается имеющаяся запись */
  async add(projectId: number, domain: string): Promise<ProjectDomain> {
    const stored = toStoredDomain(domain);
    return prisma.projectDomain.upsert({
      where: { projectId_domain: { projectId, domain: stored } },
      create: { projectId, domain: stored },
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
