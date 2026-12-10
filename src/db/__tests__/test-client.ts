import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { getTestDatabaseUrl } from './test-database-url.js';

const adapter = new PrismaPg({
  connectionString: getTestDatabaseUrl(),
});

export const testPrisma = new PrismaClient({ adapter });

export async function connectTestDatabase(): Promise<void> {
  await testPrisma.$connect();
}

export async function disconnectTestDatabase(): Promise<void> {
  await testPrisma.$disconnect();
}

/** Проект №1, аккаунт №1 и строку настроек сервиса создаёт миграция — уборка их не удаляет. */
const SEEDED_ID = 1;

/**
 * Очищает тестовую базу целиком, кроме аккаунта и проекта №1 из миграции. Связка, домены
 * и журнал проекта №1 удаляются, настройки сервиса возвращаются к строке из миграции.
 *
 * Затрагивает все строки, а не только созданные вызывающим файлом, поэтому
 * интеграционные файлы обязаны выполняться по очереди
 * (`fileParallelism: false` в vitest.integration.config.ts), а каждый запуск
 * тестов получает собственную базу (см. test-database-url.ts).
 */
export async function cleanDatabase(): Promise<void> {
  // Delete in order respecting foreign keys
  await testPrisma.messageMap.deleteMany();
  await testPrisma.ticketEvent.deleteMany();
  await testPrisma.projectEvent.deleteMany();
  await testPrisma.telegramConnection.deleteMany();
  await testPrisma.projectDomain.deleteMany();
  await testPrisma.user.deleteMany();
  await testPrisma.project.deleteMany({ where: { id: { not: SEEDED_ID } } });
  await testPrisma.account.deleteMany({ where: { id: { not: SEEDED_ID } } });
  await testPrisma.serviceSettings.update({
    where: { id: SEEDED_ID },
    data: { texts: Prisma.DbNull, substitutions: Prisma.DbNull },
  });
}
