import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { projectDomainRepository } from '../repositories/project-domain.repository.js';
import { telegramConnectionRepository } from '../repositories/telegram-connection.repository.js';

const PUBLIC_KEY_FORMAT = /^pk_[0-9a-f]{32}$/;
const BOT_TOKEN = '7000000001:AAHintegrationintegrationintegration';

describe('saas repositories', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  async function createProject(name = 'Сайт'): Promise<number> {
    const account = await accountRepository.create({ name: 'Владелец' });
    const project = await projectRepository.create({ accountId: account.id, name });
    return project.id;
  }

  describe('account.repository', () => {
    it('should store the username without @ and in lower case and find it in any form', async () => {
      const account = await accountRepository.create({ tgUsername: '@Some_Owner' });

      expect(account.tgUsername).toBe('some_owner');
      expect(account.status).toBe('PENDING');
      expect((await accountRepository.findInvitationByTgUsername('@SOME_OWNER'))?.id).toBe(
        account.id
      );
    });

    it('should find by @name only an invitation, not an account that has a Telegram id', async () => {
      await accountRepository.create({ tgUserId: 555000222n, tgUsername: 'taken_name' });

      expect(await accountRepository.findInvitationByTgUsername('taken_name')).toBeNull();

      const invitation = await accountRepository.create({ tgUsername: 'taken_name' });
      expect((await accountRepository.findInvitationByTgUsername('taken_name'))?.id).toBe(
        invitation.id
      );
    });

    it('should find an account by Telegram id and return null for an unknown one', async () => {
      const account = await accountRepository.create({ tgUserId: 555000111n, status: 'APPROVED' });

      expect((await accountRepository.findByTgUserId(555000111n))?.id).toBe(account.id);
      expect(await accountRepository.findByTgUserId(1n)).toBeNull();
      expect(await accountRepository.findById(999999)).toBeNull();
    });

    it('should update the Telegram id and the status', async () => {
      const account = await accountRepository.create({});

      await accountRepository.updateTgUserId(account.id, 777n);
      const updated = await accountRepository.updateStatus(account.id, 'BLOCKED');

      expect(updated.tgUserId).toBe(777n);
      expect(updated.status).toBe('BLOCKED');
    });
  });

  describe('project.repository', () => {
    it('should create a project with a public key the database accepts', async () => {
      const account = await accountRepository.create({});

      const project = await projectRepository.create({ accountId: account.id, name: 'Магазин' });

      expect(project.publicKey).toMatch(PUBLIC_KEY_FORMAT);
      expect(project.timezone).toBeNull();
      expect((await projectRepository.findByPublicKey(project.publicKey))?.id).toBe(project.id);
      expect(
        await projectRepository.findByPublicKey('pk_00000000000000000000000000000000')
      ).toBeNull();
    });

    it('should list projects of an account in creation order', async () => {
      const account = await accountRepository.create({});
      const first = await projectRepository.create({ accountId: account.id, name: 'Первый' });
      const second = await projectRepository.create({ accountId: account.id, name: 'Второй' });

      const projects = await projectRepository.findByAccountId(account.id);

      expect(projects.map((project) => project.id)).toEqual([first.id, second.id]);
    });

    it('should accept requests only from listed domains until any origin is allowed', async () => {
      const projectId = await createProject();

      expect((await projectRepository.findById(projectId))?.allowAnyOrigin).toBe(false);
      expect((await projectRepository.updateAllowAnyOrigin(projectId, true)).allowAnyOrigin).toBe(
        true
      );
      expect((await projectRepository.updateAllowAnyOrigin(projectId, false)).allowAnyOrigin).toBe(
        false
      );
    });

    it('should set and clear the time zone', async () => {
      const projectId = await createProject();

      expect((await projectRepository.updateTimezone(projectId, 'Europe/Moscow')).timezone).toBe(
        'Europe/Moscow'
      );
      expect((await projectRepository.updateTimezone(projectId, null)).timezone).toBeNull();
    });
  });

  describe('project-domain.repository', () => {
    it('should store a cyrillic domain in punycode and find it in either form', async () => {
      const projectId = await createProject();

      const added = await projectDomainRepository.add(projectId, 'https://Сервер-для-1с.рф/');

      expect(added.domain).toBe('xn----1-eddldb4czbcgk3p.xn--p1ai');
      expect(
        await projectDomainRepository.findByProjectAndDomain(projectId, 'сервер-для-1с.рф')
      ).not.toBeNull();
      expect(
        await projectDomainRepository.findByDomain('XN----1-EDDLDB4CZBCGK3P.XN--P1AI')
      ).toHaveLength(1);
    });

    it('should not duplicate a domain added twice', async () => {
      const projectId = await createProject();

      const first = await projectDomainRepository.add(projectId, 'example.org');
      const second = await projectDomainRepository.add(projectId, 'EXAMPLE.org');

      expect(second.id).toBe(first.id);
      expect(await projectDomainRepository.findByProjectId(projectId)).toHaveLength(1);
    });

    it('should put an added domain after the existing ones', async () => {
      const projectId = await createProject();

      await projectDomainRepository.add(projectId, 'zeta.example');
      await projectDomainRepository.add(projectId, 'alpha.example');

      expect(
        (await projectDomainRepository.findByProjectId(projectId)).map((d) => d.domain)
      ).toEqual(['zeta.example', 'alpha.example']);
    });

    it('should let two projects share a domain and remove it from one', async () => {
      const firstProject = await createProject('Первый');
      const secondProject = await createProject('Второй');
      await projectDomainRepository.add(firstProject, 'shared.example');
      await projectDomainRepository.add(secondProject, 'shared.example');

      expect(await projectDomainRepository.remove(firstProject, 'shared.example')).toBe(true);
      expect(await projectDomainRepository.remove(firstProject, 'shared.example')).toBe(false);
      expect(
        (await projectDomainRepository.findByDomain('shared.example')).map((d) => d.projectId)
      ).toEqual([secondProject]);
    });

    it.each(['', '   ', '*'])('should refuse to store "%s"', async (domain) => {
      const projectId = await createProject();

      await expect(projectDomainRepository.add(projectId, domain)).rejects.toThrow('Not a domain');
    });
  });

  describe('telegram-connection.repository', () => {
    it('should keep the token unreadable in the database and decrypt it only through getBotToken', async () => {
      const projectId = await createProject();

      const created = await telegramConnectionRepository.create({
        projectId,
        botId: 7000000001n,
        botUsername: 'integration_bot',
        botToken: BOT_TOKEN,
        groupId: -1009000000001n,
      });
      const [raw] = await testPrisma.$queryRaw<{ bot_token_encrypted: string }[]>`
        SELECT bot_token_encrypted FROM telegram_connections WHERE project_id = ${projectId}`;

      expect(raw?.bot_token_encrypted).toMatch(/^v1:/);
      expect(raw?.bot_token_encrypted).not.toContain(BOT_TOKEN);
      expect(created.botTokenEncrypted).toBe(raw?.bot_token_encrypted);
      expect(created.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(await telegramConnectionRepository.getBotToken(projectId)).toBe(BOT_TOKEN);
    });

    it('should find a connection by project, bot and group', async () => {
      const projectId = await createProject();
      const created = await telegramConnectionRepository.create({
        projectId,
        botId: 7000000002n,
        botUsername: 'second_bot',
        botToken: BOT_TOKEN,
        groupId: -1009000000002n,
      });

      expect((await telegramConnectionRepository.findByProjectId(projectId))?.id).toBe(created.id);
      expect((await telegramConnectionRepository.findByBotId(7000000002n))?.id).toBe(created.id);
      expect((await telegramConnectionRepository.findByGroupId(-1009000000002n))?.id).toBe(
        created.id
      );
      expect(await telegramConnectionRepository.findByBotId(1n)).toBeNull();
      expect(await telegramConnectionRepository.getBotToken(999999)).toBeNull();
    });

    it('should list startable connections without revoked tokens in project order', async () => {
      const revokedProjectId = await createProject('Отозван');
      const activeProjectId = await createProject('Работает');
      const lostProjectId = await createProject('Без группы');
      await telegramConnectionRepository.create({
        projectId: revokedProjectId,
        botId: 7000000011n,
        botUsername: 'revoked_bot',
        botToken: BOT_TOKEN,
      });
      await telegramConnectionRepository.create({
        projectId: activeProjectId,
        botId: 7000000012n,
        botUsername: 'active_bot',
        botToken: BOT_TOKEN,
      });
      await telegramConnectionRepository.create({
        projectId: lostProjectId,
        botId: 7000000013n,
        botUsername: 'lost_bot',
        botToken: BOT_TOKEN,
      });
      await telegramConnectionRepository.update(revokedProjectId, { status: 'TOKEN_REVOKED' });
      await telegramConnectionRepository.update(lostProjectId, { status: 'GROUP_LOST' });

      const startable = await telegramConnectionRepository.findStartable();

      expect(startable.map((connection) => connection.projectId)).toEqual([
        activeProjectId,
        lostProjectId,
      ]);
    });

    it('should replace the token and stamp the status change', async () => {
      const projectId = await createProject();
      await telegramConnectionRepository.create({
        projectId,
        botId: 7000000003n,
        botUsername: 'third_bot',
        botToken: BOT_TOKEN,
      });

      const updated = await telegramConnectionRepository.update(projectId, {
        botToken: '7000000003:AAHnewtokennewtokennewtoken',
        status: 'TOKEN_REVOKED',
      });

      expect(updated.status).toBe('TOKEN_REVOKED');
      expect(updated.statusChangedAt).toBeInstanceOf(Date);
      expect(updated.botUsername).toBe('third_bot');
      expect(await telegramConnectionRepository.getBotToken(projectId)).toBe(
        '7000000003:AAHnewtokennewtokennewtoken'
      );
    });

    it('should not read a token moved into the connection of another project', async () => {
      const firstProjectId = await createProject('Первый');
      const secondProjectId = await createProject('Второй');
      const first = await telegramConnectionRepository.create({
        projectId: firstProjectId,
        botId: 7000000004n,
        botUsername: 'first_bot',
        botToken: BOT_TOKEN,
      });
      await telegramConnectionRepository.create({
        projectId: secondProjectId,
        botId: 7000000005n,
        botUsername: 'second_bot',
        botToken: '7000000005:AAHsecondsecondsecondsecond',
      });

      await testPrisma.telegramConnection.update({
        where: { projectId: secondProjectId },
        data: { botTokenEncrypted: first.botTokenEncrypted },
      });

      await expect(telegramConnectionRepository.getBotToken(secondProjectId)).rejects.toThrow(
        'wrong key or damaged value'
      );
    });

    it('should keep the group link time and author when the same group is given again', async () => {
      const projectId = await createProject();
      const created = await telegramConnectionRepository.create({
        projectId,
        botId: 7000000006n,
        botUsername: 'sixth_bot',
        botToken: BOT_TOKEN,
        groupId: -1009000000006n,
        groupLinkedByTgUserId: 555n,
      });

      const same = await telegramConnectionRepository.update(projectId, {
        groupId: -1009000000006n,
        groupLinkedByTgUserId: 777n,
      });
      const moved = await telegramConnectionRepository.update(projectId, {
        groupId: -1009000000007n,
        groupLinkedByTgUserId: 888n,
      });

      expect(same.groupLinkedAt).toEqual(created.groupLinkedAt);
      expect(same.groupLinkedByTgUserId).toBe(555n);
      expect(moved.groupLinkedAt?.getTime()).toBeGreaterThanOrEqual(
        created.groupLinkedAt?.getTime() ?? Infinity
      );
      expect(moved.groupLinkedByTgUserId).toBe(888n);
    });
  });
});
