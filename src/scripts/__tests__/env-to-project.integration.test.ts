import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../db/__tests__/test-client.js';
import { migrateEnvToProject } from '../env-to-project.js';
import type { EnvProjectSource } from '../env-to-project.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';

const SOURCE: EnvProjectSource = {
  botToken: '7111111111:AAHenvtoenvtoenvtoenvtoenvtoenvto',
  botUsername: 'env_support_bot',
  supportGroupId: '-1001111111111',
  allowedOrigins: 'example.org, https://Shop.Example.net/, сервер-для-1с.рф, *, example.org',
  timezone: 'Europe/Saratov',
};

const PROJECT_ID = 1;

function reportText(report: { done: string[]; conflicts: string[]; warnings: string[] }): string {
  return [...report.done, ...report.conflicts, ...report.warnings].join('\n');
}

async function domainsOfProject(): Promise<string[]> {
  const rows = await testPrisma.projectDomain.findMany({
    where: { projectId: PROJECT_ID },
    orderBy: { domain: 'asc' },
  });
  return rows.map((row) => row.domain);
}

describe('env-to-project', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await testPrisma.project.update({
      where: { id: PROJECT_ID },
      data: { timezone: null, allowAnyOrigin: false },
    });
    await testPrisma.account.update({ where: { id: 1 }, data: { tgUserId: null } });
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    // Уборка оставляет проект и аккаунт №1 из миграции — их поля возвращаем сами
    await cleanDatabase();
    await testPrisma.project.update({
      where: { id: PROJECT_ID },
      data: { timezone: null, allowAnyOrigin: false },
    });
    await testPrisma.account.update({ where: { id: 1 }, data: { tgUserId: null } });
  });

  describe('migrateEnvToProject', () => {
    it('should fill project #1 from the environment on the first run', async () => {
      const report = await migrateEnvToProject({ source: SOURCE, force: false });

      const connection = await telegramConnectionRepository.findByProjectId(PROJECT_ID);
      expect(report.conflicts).toEqual([]);
      expect(connection).toMatchObject({
        botId: 7111111111n,
        botUsername: 'env_support_bot',
        groupId: -1001111111111n,
        status: 'ACTIVE',
      });
      expect(connection?.botTokenEncrypted).not.toContain(SOURCE.botToken);
      expect(await telegramConnectionRepository.getBotToken(PROJECT_ID)).toBe(SOURCE.botToken);
      expect(await domainsOfProject()).toEqual([
        'example.org',
        'shop.example.net',
        'xn----1-eddldb4czbcgk3p.xn--p1ai',
      ]);
      expect((await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.timezone).toBe(
        'Europe/Saratov'
      );
      expect((await testPrisma.account.findUnique({ where: { id: 1 } }))?.tgUserId).toBeNull();
      expect(
        (await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.allowAnyOrigin
      ).toBe(true);
      expect(report.done.join('\n')).toContain('приём с любых сайтов: включён');
      expect(report.warnings).toEqual([]);
    });

    it('should change nothing and duplicate nothing on a repeated run', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false, ownerTgUserId: 222000333n });
      const before = await telegramConnectionRepository.findByProjectId(PROJECT_ID);

      const report = await migrateEnvToProject({
        source: SOURCE,
        force: false,
        ownerTgUserId: 222000333n,
      });

      const after = await telegramConnectionRepository.findByProjectId(PROJECT_ID);
      expect(report.conflicts).toEqual([]);
      expect(after?.id).toBe(before?.id);
      expect(after?.webhookSecret).toBe(before?.webhookSecret);
      expect(after?.botTokenEncrypted).toBe(before?.botTokenEncrypted);
      expect(await domainsOfProject()).toHaveLength(3);
      expect(await testPrisma.telegramConnection.count()).toBe(1);
      expect(report.done.join('\n')).toContain('связка с Telegram: без изменений');
    });

    it('should never print the token', async () => {
      const first = await migrateEnvToProject({ source: SOURCE, force: false });
      const changed = { ...SOURCE, botToken: '7111111111:AAHanotheranotheranotheranother' };
      const conflicting = await migrateEnvToProject({ source: changed, force: false });
      const forced = await migrateEnvToProject({ source: changed, force: true });

      for (const report of [first, conflicting, forced]) {
        expect(reportText(report)).not.toContain('AAH');
      }
    });

    it('should report a different value without overwriting it', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false, ownerTgUserId: 222000333n });
      const changed: EnvProjectSource = {
        ...SOURCE,
        botToken: '7222222222:AAHchangedchangedchangedchanged',
        botUsername: 'other_bot',
        supportGroupId: '-1002222222222',
        timezone: 'Europe/Moscow',
      };

      const report = await migrateEnvToProject({
        source: changed,
        force: false,
        ownerTgUserId: 444n,
      });

      expect(report.conflicts.join('\n')).toMatch(/номер бота.*имя бота.*токен бота.*группа/s);
      expect(report.conflicts.join('\n')).toContain('часовой пояс');
      expect(report.conflicts.join('\n')).toContain('владельца');
      expect(await telegramConnectionRepository.getBotToken(PROJECT_ID)).toBe(SOURCE.botToken);
      expect((await telegramConnectionRepository.findByProjectId(PROJECT_ID))?.botUsername).toBe(
        'env_support_bot'
      );
      expect((await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.timezone).toBe(
        'Europe/Saratov'
      );
      expect((await testPrisma.account.findUnique({ where: { id: 1 } }))?.tgUserId).toBe(
        222000333n
      );
    });

    it('should overwrite different values with force and keep the webhook secret', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false, ownerTgUserId: 222000333n });
      const before = await telegramConnectionRepository.findByProjectId(PROJECT_ID);
      await telegramConnectionRepository.update(PROJECT_ID, { status: 'GROUP_LOST' });
      const changed: EnvProjectSource = {
        ...SOURCE,
        botToken: '7222222222:AAHchangedchangedchangedchanged',
        botUsername: 'other_bot',
        timezone: 'Europe/Moscow',
      };

      const report = await migrateEnvToProject({
        source: changed,
        force: true,
        ownerTgUserId: 444n,
      });

      const after = await telegramConnectionRepository.findByProjectId(PROJECT_ID);
      expect(report.conflicts).toEqual([]);
      expect(after).toMatchObject({
        botId: 7222222222n,
        botUsername: 'other_bot',
        status: 'ACTIVE',
      });
      expect(after?.webhookSecret).toBe(before?.webhookSecret);
      expect(after?.groupLinkedAt).toEqual(before?.groupLinkedAt);
      expect(await telegramConnectionRepository.getBotToken(PROJECT_ID)).toBe(changed.botToken);
      expect((await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.timezone).toBe(
        'Europe/Moscow'
      );
      expect((await testPrisma.account.findUnique({ where: { id: 1 } }))?.tgUserId).toBe(444n);
    });

    it('should treat a token encrypted with another key as different', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false });
      await testPrisma.telegramConnection.update({
        where: { projectId: PROJECT_ID },
        data: { botTokenEncrypted: 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA' },
      });

      const report = await migrateEnvToProject({ source: SOURCE, force: false });

      expect(report.conflicts).toEqual([
        'связка с Telegram, токен бота: в базе другой или не расшифровывается текущим ключом — не перезаписано, нужен --force',
      ]);
    });

    it('should keep domains that are in the database but not in the environment', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false });

      await migrateEnvToProject({
        source: { ...SOURCE, allowedOrigins: 'new.example' },
        force: true,
      });

      expect(await domainsOfProject()).toEqual([
        'example.org',
        'new.example',
        'shop.example.net',
        'xn----1-eddldb4czbcgk3p.xn--p1ai',
      ]);
    });

    it('should skip entries without a domain with a warning and add the rest', async () => {
      const report = await migrateEnvToProject({
        source: { ...SOURCE, allowedOrigins: 'dellshop.ru, https://, :8080, newsite.ru' },
        force: false,
      });

      expect(await domainsOfProject()).toEqual(['dellshop.ru', 'newsite.ru']);
      expect(report.conflicts).toEqual([]);
      expect(report.warnings).toHaveLength(2);
      expect(report.warnings[0]).toContain('"https://"');
      expect(report.warnings[1]).toContain('":8080"');
      expect(await testPrisma.telegramConnection.count()).toBe(1);
    });

    it('should leave any origin off when ALLOWED_ORIGINS has no *', async () => {
      const report = await migrateEnvToProject({
        source: { ...SOURCE, allowedOrigins: 'example.org' },
        force: false,
      });

      expect(
        (await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.allowAnyOrigin
      ).toBe(false);
      expect(report.done.join('\n')).toContain('приём с любых сайтов: без изменений (выключен)');
    });

    it('should switch any origin off only with force', async () => {
      await migrateEnvToProject({ source: SOURCE, force: false });
      const withoutStar = { ...SOURCE, allowedOrigins: 'example.org' };

      const kept = await migrateEnvToProject({ source: withoutStar, force: false });
      const keptFlag = (await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))
        ?.allowAnyOrigin;
      const forced = await migrateEnvToProject({ source: withoutStar, force: true });

      expect(kept.conflicts).toEqual([
        'приём с любых сайтов: в базе включён, в ALLOWED_ORIGINS нет * — не выключено, нужен --force',
      ]);
      expect(keptFlag).toBe(true);
      expect(forced.conflicts).toEqual([]);
      expect(
        (await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.allowAnyOrigin
      ).toBe(false);
    });

    it('should refuse a bot token of the wrong shape before writing anything', async () => {
      await expect(
        migrateEnvToProject({ source: { ...SOURCE, botToken: 'not-a-token' }, force: false })
      ).rejects.toThrow('BOT_TOKEN does not look like');
      expect(await testPrisma.telegramConnection.count()).toBe(0);
      expect(
        (await testPrisma.project.findUnique({ where: { id: PROJECT_ID } }))?.timezone
      ).toBeNull();
    });
  });
});
