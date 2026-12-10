import { randomBytes } from 'node:crypto';
import type { Project } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Случайных байт в публичном ключе: 16 байт — 32 шестнадцатеричных знака */
const PUBLIC_KEY_BYTES = 16;

export interface CreateProjectData {
  accountId: number;
  name: string;
  timezone?: string | null | undefined;
}

/**
 * Публичный ключ проекта для строки вставки виджета: 'pk_' и 32 шестнадцатеричных
 * знака. Тот же вид требует правило базы projects_public_key_format.
 */
export function generatePublicKey(): string {
  return `pk_${randomBytes(PUBLIC_KEY_BYTES).toString('hex')}`;
}

export const projectRepository = {
  async findById(id: number): Promise<Project | null> {
    return prisma.project.findUnique({ where: { id } });
  },

  async findByPublicKey(publicKey: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { publicKey } });
  },

  async findByAccountId(accountId: number): Promise<Project[]> {
    return prisma.project.findMany({ where: { accountId }, orderBy: { id: 'asc' } });
  },

  async create(data: CreateProjectData): Promise<Project> {
    return prisma.project.create({
      data: {
        accountId: data.accountId,
        name: data.name,
        publicKey: generatePublicKey(),
        timezone: data.timezone ?? null,
      },
    });
  },

  /** true — принимать обращения с любых сайтов, без проверки домена */
  async updateAllowAnyOrigin(id: number, allowAnyOrigin: boolean): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { allowAnyOrigin } });
  },

  /** null — вернуть часовой пояс сервиса по умолчанию */
  async updateTimezone(id: number, timezone: string | null): Promise<Project> {
    return prisma.project.update({ where: { id }, data: { timezone } });
  },
};
