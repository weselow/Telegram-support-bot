import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import type { User } from '../../generated/prisma/client.js';
import { userRepository } from '../repositories/user.repository.js';
import { messageRepository } from '../repositories/message.repository.js';
import { eventRepository } from '../repositories/event.repository.js';
import { webLinkTokenRepository } from '../repositories/web-link-token.repository.js';
import { projectDomainRepository } from '../repositories/project-domain.repository.js';
import { telegramConnectionRepository } from '../repositories/telegram-connection.repository.js';
import { processLinkToken } from '../../services/web-chat.service.js';

/**
 * Изоляция проектов на уровне базы: у двух проектов один и тот же Telegram-номер
 * посетителя, один номер темы, один file_id и общий домен. Запрос с номером
 * одного проекта не находит и не меняет записи другого. Проект A заводится первым:
 * запрос без отбора по проекту вернул бы его запись и на вопрос про проект B.
 */

const TG_USER = 700_000_001n;
const TOPIC = 42;
const FILE_ID = 'AgACAgIAAxkBAAIisolated-file_A';
const BOT_TOKEN_A = '7000000001:AAHisolationisolationisolationAAAA';

describe('project isolation in repositories', () => {
  let projectA: number;
  let projectB: number;
  let visitorA: User;
  let visitorB: User;

  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    const account = await testPrisma.account.create({ data: { name: 'Владелец' } });
    projectA = (
      await testPrisma.project.create({
        data: { accountId: account.id, name: 'A', publicKey: 'pk_' + 'a'.repeat(32) },
      })
    ).id;
    projectB = (
      await testPrisma.project.create({
        data: { accountId: account.id, name: 'B', publicKey: 'pk_' + 'b'.repeat(32) },
      })
    ).id;
    visitorA = await userRepository.create({
      projectId: projectA,
      tgUserId: TG_USER,
      tgUsername: 'same_person',
      tgFirstName: 'Анна',
      topicId: TOPIC,
    });
    visitorB = await userRepository.create({
      projectId: projectB,
      tgUserId: TG_USER,
      tgUsername: 'same_person',
      tgFirstName: 'Анна',
      topicId: TOPIC,
    });
  });

  describe('users', () => {
    it('should find by Telegram id only the visitor of the asked project', async () => {
      expect((await userRepository.findByTgUserId(projectA, TG_USER))?.id).toBe(visitorA.id);
      expect((await userRepository.findByTgUserId(projectB, TG_USER))?.id).toBe(visitorB.id);
    });

    it('should find by topic only the ticket of the asked project', async () => {
      expect((await userRepository.findByTopicId(projectA, TOPIC))?.id).toBe(visitorA.id);
      expect((await userRepository.findByTopicId(projectB, TOPIC))?.id).toBe(visitorB.id);
    });

    it('should not find a visitor in a project where the person never wrote', async () => {
      await testPrisma.user.delete({ where: { id: visitorB.id } });

      expect(await userRepository.findByTgUserId(projectB, TG_USER)).toBeNull();
      expect(await userRepository.findByTopicId(projectB, TOPIC)).toBeNull();
    });

    it('should count open tickets of each project apart', async () => {
      await userRepository.updateStatus(visitorB.id, 'CLOSED');

      const counts = await userRepository.countOpenByProject([projectA, projectB]);

      expect(counts.get(projectA)).toBe(1);
      expect(counts.has(projectB)).toBe(false);
    });

    it('should change the status of one visitor and leave the same person in the other project', async () => {
      await userRepository.updateStatus(visitorA.id, 'CLOSED');

      expect((await userRepository.findById(visitorB.id))?.status).toBe('NEW');
    });
  });

  describe('messages_map', () => {
    beforeEach(async () => {
      await messageRepository.create({
        userId: visitorA.id,
        dmMessageId: 10,
        topicMessageId: 100,
        direction: 'USER_TO_SUPPORT',
        channel: 'TELEGRAM',
        text: 'Секрет проекта A',
        mediaFileId: FILE_ID,
        mediaType: 'IMAGE',
      });
    });

    it('should not find a message of project A by the visitor of project B', async () => {
      expect(await messageRepository.findByTopicMessageId(visitorA.id, 100)).not.toBeNull();
      expect(await messageRepository.findByTopicMessageId(visitorB.id, 100)).toBeNull();
      expect(await messageRepository.findByDmMessageId(visitorB.id, 10)).toBeNull();
    });

    it('should not show the history of project A to the visitor of project B', async () => {
      const history = await messageRepository.getHistory(visitorB.id);

      expect(history).toEqual([]);
      expect((await messageRepository.getHistory(visitorA.id)).map((m) => m.text)).toEqual([
        'Секрет проекта A',
      ]);
    });

    it('should find a file for the visitor only in the project of its ticket', async () => {
      expect(await messageRepository.findByMediaFileIdForVisitor(FILE_ID, projectA)).not.toBeNull();
      expect(await messageRepository.findByMediaFileIdForVisitor(FILE_ID, projectB)).toBeNull();
    });

    it('should find a file for the owner only in the project of its ticket', async () => {
      expect(await messageRepository.findByMediaFileIdInProject(FILE_ID, projectA)).not.toBeNull();
      expect(await messageRepository.findByMediaFileIdInProject(FILE_ID, projectB)).toBeNull();
    });
  });

  describe('ticket_events', () => {
    it('should give the events of one visitor only', async () => {
      await eventRepository.create({ userId: visitorA.id, eventType: 'OPENED' });

      expect(await eventRepository.findByUserId(visitorB.id)).toEqual([]);
      expect(await eventRepository.findByUserId(visitorA.id)).toHaveLength(1);
    });
  });

  describe('web_link_tokens', () => {
    const ACCOUNT = { tgUserId: 900_000_001n, tgUsername: 'linker', tgFirstName: 'Ира' };

    it('should not link a visitor of project A through the bot of project B', async () => {
      const webVisitor = await userRepository.createWebUser({
        projectId: projectA,
        webSessionId: '550e8400-e29b-41d4-a716-446655440a01',
      });
      const { token, id } = await webLinkTokenRepository.create(webVisitor.id);

      expect(await processLinkToken(token, projectB, ACCOUNT)).toBeNull();
      expect((await userRepository.findById(webVisitor.id))?.tgUserId).toBeNull();
      expect((await webLinkTokenRepository.findByToken(token))?.usedAt).toBeNull();

      const linked = await processLinkToken(token, projectA, ACCOUNT);
      expect(linked?.tgUserId).toBe(ACCOUNT.tgUserId);
      expect((await testPrisma.webLinkToken.findUnique({ where: { id } }))?.usedAt).not.toBeNull();
    });
  });

  describe('project_domains', () => {
    beforeEach(async () => {
      await projectDomainRepository.add(projectA, 'shared.example');
      await projectDomainRepository.add(projectA, 'only-a.example');
      await projectDomainRepository.add(projectB, 'shared.example');
    });

    it('should list only the domains of the asked project', async () => {
      const domainsB = await projectDomainRepository.findByProjectId(projectB);

      expect(domainsB.map((d) => d.domain)).toEqual(['shared.example']);
      expect(domainsB[0]?.position).toBe(0);
    });

    it('should not find a domain of project A in project B', async () => {
      expect(
        await projectDomainRepository.findByProjectAndDomain(projectB, 'only-a.example')
      ).toBeNull();
      expect(await projectDomainRepository.remove(projectB, 'only-a.example')).toBe(false);
      expect(
        await projectDomainRepository.findByProjectAndDomain(projectA, 'only-a.example')
      ).not.toBeNull();
    });

    it('should remove a shared domain from one project only', async () => {
      expect(await projectDomainRepository.remove(projectA, 'shared.example')).toBe(true);

      expect(
        await projectDomainRepository.findByProjectAndDomain(projectB, 'shared.example')
      ).not.toBeNull();
    });
  });

  describe('telegram_connections', () => {
    beforeEach(async () => {
      await telegramConnectionRepository.create({
        projectId: projectA,
        botId: 7_000_000_001n,
        botUsername: 'shop_a_bot',
        botToken: BOT_TOKEN_A,
        groupId: -1_001_000_000_001n,
      });
    });

    it('should not give the connection or the bot token of project A to project B', async () => {
      expect(await telegramConnectionRepository.findByProjectId(projectB)).toBeNull();
      expect(await telegramConnectionRepository.getBotToken(projectB)).toBeNull();
      expect(await telegramConnectionRepository.getBotToken(projectA)).toBe(BOT_TOKEN_A);
    });

    it('should change the connection of one project and leave the other', async () => {
      await telegramConnectionRepository.create({
        projectId: projectB,
        botId: 7_000_000_002n,
        botUsername: 'shop_b_bot',
        botToken: '7000000002:AAHotherotherotherotherotherotherBB',
      });

      await telegramConnectionRepository.update(projectB, {
        groupId: -1_001_000_000_002n,
        status: 'GROUP_LOST',
      });

      const a = await telegramConnectionRepository.findByProjectId(projectA);
      expect(a?.groupId).toBe(-1_001_000_000_001n);
      expect(a?.status).toBe('ACTIVE');
    });

    it('should not decrypt the token of project A moved into the row of project B', async () => {
      const a = await testPrisma.telegramConnection.findUniqueOrThrow({
        where: { projectId: projectA },
      });
      await testPrisma.telegramConnection.create({
        data: {
          projectId: projectB,
          botId: 7_000_000_003n,
          botUsername: 'stolen_bot',
          botTokenEncrypted: a.botTokenEncrypted,
          webhookSecret: 'secret-b',
        },
      });

      await expect(telegramConnectionRepository.getBotToken(projectB)).rejects.toThrow();
    });
  });
});
