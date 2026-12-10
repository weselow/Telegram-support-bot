import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { messageRepository } from '../repositories/message.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';

describe('Repositories Integration Tests', () => {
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

  describe('User Repository', () => {
    it('should create and find user by tgUserId', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(123456789),
          tgUsername: 'testuser',
          tgFirstName: 'Test',
          topicId: 100,
        },
      });

      const found = await userRepository.findByTgUserId(BigInt(123456789));

      expect(found).not.toBeNull();
      expect(found?.id).toBe(user.id);
      expect(found?.tgFirstName).toBe('Test');
    });

    it('should find user by topicId', async () => {
      await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(111222333),
          tgUsername: null,
          tgFirstName: 'Jane',
          topicId: 200,
        },
      });

      const found = await userRepository.findByTopicId(200);

      expect(found).not.toBeNull();
      expect(found?.tgFirstName).toBe('Jane');
    });

    it('should update user status', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(444555666),
          tgFirstName: 'Bob',
          topicId: 300,
        },
      });

      expect(user.status).toBe('NEW');

      const updated = await testPrisma.user.update({
        where: { id: user.id },
        data: { status: 'IN_PROGRESS' },
      });

      expect(updated.status).toBe('IN_PROGRESS');
    });

    it('should update user phone', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(777888999),
          tgFirstName: 'Alice',
          topicId: 400,
        },
      });

      expect(user.phone).toBeNull();

      const updated = await testPrisma.user.update({
        where: { id: user.id },
        data: { phone: '+79001234567' },
      });

      expect(updated.phone).toBe('+79001234567');
    });

    it('should handle BigInt correctly', async () => {
      const largeTgId = BigInt('9223372036854775807'); // Max BigInt

      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: largeTgId,
          tgFirstName: 'BigUser',
          topicId: 500,
        },
      });

      const found = await userRepository.findByTgUserId(largeTgId);

      expect(found?.tgUserId).toBe(largeTgId);
    });

    it('should store sourceUrl and sourceCity', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(101010),
          tgFirstName: 'Visitor',
          topicId: 600,
          sourceUrl: 'https://example.com/product/123',
          sourceCity: 'Москва',
        },
      });

      expect(user.sourceUrl).toBe('https://example.com/product/123');
      expect(user.sourceCity).toBe('Москва');
    });
  });

  describe('User Repository: project scope', () => {
    async function createOtherProject(): Promise<number> {
      const project = await testPrisma.project.create({
        data: { accountId: 1, name: 'Другой проект', publicKey: 'other-project-key' },
      });
      return project.id;
    }

    it('should create Telegram and web users in the default project', async () => {
      const tgUser = await userRepository.create({
        tgUserId: BigInt(202020),
        tgUsername: null,
        tgFirstName: 'Telegram',
        topicId: 900,
      });
      const webUser = await userRepository.createWebUser({ webSessionId: 'web-session-1' });

      expect(tgUser.projectId).toBe(DEFAULT_PROJECT_ID);
      expect(webUser.projectId).toBe(DEFAULT_PROJECT_ID);
    });

    it('should allow the same tgUserId and topicId in different projects', async () => {
      const otherProjectId = await createOtherProject();
      await testPrisma.user.create({
        data: { projectId: DEFAULT_PROJECT_ID, tgUserId: BigInt(303030), topicId: 950 },
      });

      const other = await testPrisma.user.create({
        data: { projectId: otherProjectId, tgUserId: BigInt(303030), topicId: 950 },
      });

      expect(other.projectId).toBe(otherProjectId);
    });

    it('should reject the same tgUserId twice in one project', async () => {
      await testPrisma.user.create({
        data: { projectId: DEFAULT_PROJECT_ID, tgUserId: BigInt(404040) },
      });

      await expect(
        testPrisma.user.create({
          data: { projectId: DEFAULT_PROJECT_ID, tgUserId: BigInt(404040) },
        })
      ).rejects.toThrow();
    });

    it('should find by tgUserId and topicId only in the default project', async () => {
      const otherProjectId = await createOtherProject();
      await testPrisma.user.create({
        data: { projectId: otherProjectId, tgUserId: BigInt(505050), topicId: 960 },
      });

      expect(await userRepository.findByTgUserId(BigInt(505050))).toBeNull();
      expect(await userRepository.findByTopicId(960)).toBeNull();
    });
  });

  describe('MessageMap Repository', () => {
    let testUserId: string;

    beforeEach(async () => {
      await cleanDatabase();
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(999888777),
          tgFirstName: 'MsgUser',
          topicId: 700,
        },
      });
      testUserId = user.id;
    });

    it('should create message mapping', async () => {
      const mapping = await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          dmMessageId: 1,
          topicMessageId: 100,
          direction: 'USER_TO_SUPPORT',
        },
      });

      expect(mapping.dmMessageId).toBe(1);
      expect(mapping.topicMessageId).toBe(100);
      expect(mapping.direction).toBe('USER_TO_SUPPORT');
    });

    it('should find by dmMessageId (composite unique)', async () => {
      await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          dmMessageId: 5,
          topicMessageId: 500,
          direction: 'USER_TO_SUPPORT',
        },
      });

      const found = await testPrisma.messageMap.findUnique({
        where: {
          userId_dmMessageId: {
            userId: testUserId,
            dmMessageId: 5,
          },
        },
      });

      expect(found).not.toBeNull();
      expect(found?.topicMessageId).toBe(500);
    });

    it('should find by topicMessageId (composite unique)', async () => {
      await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          dmMessageId: 10,
          topicMessageId: 1000,
          direction: 'SUPPORT_TO_USER',
        },
      });

      const found = await testPrisma.messageMap.findUnique({
        where: {
          userId_topicMessageId: {
            userId: testUserId,
            topicMessageId: 1000,
          },
        },
      });

      expect(found).not.toBeNull();
      expect(found?.dmMessageId).toBe(10);
      expect(found?.direction).toBe('SUPPORT_TO_USER');
    });

    it('should store text and media of a mirrored Telegram message', async () => {
      await messageRepository.create({
        userId: testUserId,
        dmMessageId: 30,
        topicMessageId: 300,
        direction: 'SUPPORT_TO_USER',
        channel: 'TELEGRAM',
        text: '[Голосовое сообщение]',
        mediaFileId: 'voice-file-id',
        mediaDuration: 12,
      });

      const history = await messageRepository.getHistory(testUserId);

      expect(history).toHaveLength(1);
      expect(history[0]?.text).toBe('[Голосовое сообщение]');
      expect(history[0]?.channel).toBe('TELEGRAM');
      expect(history[0]?.mediaFileId).toBe('voice-file-id');
      expect(history[0]?.mediaDuration).toBe(12);
    });

    it('should reject a second record with the same topicMessageId', async () => {
      await messageRepository.create({
        userId: testUserId,
        dmMessageId: 40,
        topicMessageId: 400,
        direction: 'SUPPORT_TO_USER',
        channel: 'TELEGRAM',
        text: 'Ответ поддержки',
      });

      await expect(
        messageRepository.createWebMessage({
          userId: testUserId,
          topicMessageId: 400,
          direction: 'SUPPORT_TO_USER',
          channel: 'TELEGRAM',
          text: 'Ответ поддержки',
        })
      ).rejects.toThrow();

      const history = await messageRepository.getHistory(testUserId);
      expect(history).toHaveLength(1);
    });

    it('should cascade delete when user is deleted', async () => {
      await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          dmMessageId: 20,
          topicMessageId: 200,
          direction: 'USER_TO_SUPPORT',
        },
      });

      await testPrisma.user.delete({ where: { id: testUserId } });

      const messages = await testPrisma.messageMap.findMany({
        where: { userId: testUserId },
      });

      expect(messages).toHaveLength(0);
    });
  });

  describe('TicketEvent Repository', () => {
    let testUserId: string;

    beforeEach(async () => {
      await cleanDatabase();
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          tgUserId: BigInt(666555444),
          tgFirstName: 'EventUser',
          topicId: 800,
        },
      });
      testUserId = user.id;
    });

    it('should create event with all fields', async () => {
      const event = await testPrisma.ticketEvent.create({
        data: {
          userId: testUserId,
          eventType: 'OPENED',
          question: 'Как заказать товар?',
          sourceUrl: 'https://shop.example.com/item/42',
        },
      });

      expect(event.eventType).toBe('OPENED');
      expect(event.question).toBe('Как заказать товар?');
      expect(event.sourceUrl).toBe('https://shop.example.com/item/42');
    });

    it('should create status change event', async () => {
      const event = await testPrisma.ticketEvent.create({
        data: {
          userId: testUserId,
          eventType: 'STATUS_CHANGED',
          oldValue: 'NEW',
          newValue: 'IN_PROGRESS',
        },
      });

      expect(event.eventType).toBe('STATUS_CHANGED');
      expect(event.oldValue).toBe('NEW');
      expect(event.newValue).toBe('IN_PROGRESS');
    });

    it('should find events by userId ordered by createdAt desc', async () => {
      await testPrisma.ticketEvent.create({
        data: { userId: testUserId, eventType: 'OPENED' },
      });

      await testPrisma.ticketEvent.create({
        data: { userId: testUserId, eventType: 'STATUS_CHANGED' },
      });

      await testPrisma.ticketEvent.create({
        data: { userId: testUserId, eventType: 'CLOSED' },
      });

      const events = await testPrisma.ticketEvent.findMany({
        where: { userId: testUserId },
        orderBy: { createdAt: 'desc' },
      });

      expect(events).toHaveLength(3);
      expect(events[0]?.eventType).toBe('CLOSED');
      expect(events[2]?.eventType).toBe('OPENED');
    });

    it('should cascade delete when user is deleted', async () => {
      await testPrisma.ticketEvent.create({
        data: { userId: testUserId, eventType: 'OPENED' },
      });

      await testPrisma.user.delete({ where: { id: testUserId } });

      const events = await testPrisma.ticketEvent.findMany({
        where: { userId: testUserId },
      });

      expect(events).toHaveLength(0);
    });
  });
});
