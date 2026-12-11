import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { messageRepository } from '../repositories/message.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { serviceSettingsRepository } from '../repositories/service-settings.repository.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';
import { projectEventRepository } from '../repositories/project-event.repository.js';

const PUBLIC_KEY_FORMAT = /^pk_[0-9a-f]{32}$/;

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

      const found = await userRepository.findByTgUserId(DEFAULT_PROJECT_ID, BigInt(123456789));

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

      const found = await userRepository.findByTopicId(DEFAULT_PROJECT_ID, 200);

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

      const found = await userRepository.findByTgUserId(DEFAULT_PROJECT_ID, largeTgId);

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
        data: {
          accountId: 1,
          name: 'Другой проект',
          publicKey: 'pk_00000000000000000000000000000002',
        },
      });
      return project.id;
    }

    it('should create Telegram and web users in the given project', async () => {
      const otherProjectId = await createOtherProject();
      const tgUser = await userRepository.create({
        projectId: otherProjectId,
        tgUserId: BigInt(202020),
        tgUsername: null,
        tgFirstName: 'Telegram',
        topicId: 900,
      });
      const webUser = await userRepository.createWebUser({
        projectId: otherProjectId,
        webSessionId: 'web-session-1',
      });

      expect(tgUser.projectId).toBe(otherProjectId);
      expect(webUser.projectId).toBe(otherProjectId);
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

    it('should keep one tgUserId in two projects as two different visitors', async () => {
      const otherProjectId = await createOtherProject();
      const visitor = {
        tgUserId: BigInt(505050),
        tgUsername: null,
        tgFirstName: 'Двое',
        topicId: 960,
      };
      const inDefault = await userRepository.create({ ...visitor, projectId: DEFAULT_PROJECT_ID });
      const inOther = await userRepository.create({ ...visitor, projectId: otherProjectId });

      expect(inOther.id).not.toBe(inDefault.id);
      expect((await userRepository.findByTgUserId(DEFAULT_PROJECT_ID, BigInt(505050)))?.id).toBe(
        inDefault.id
      );
      expect((await userRepository.findByTgUserId(otherProjectId, BigInt(505050)))?.id).toBe(
        inOther.id
      );
      expect((await userRepository.findByTopicId(DEFAULT_PROJECT_ID, 960))?.id).toBe(inDefault.id);
      expect((await userRepository.findByTopicId(otherProjectId, 960))?.id).toBe(inOther.id);
    });

    it('should not find a visitor of another project', async () => {
      const otherProjectId = await createOtherProject();
      await testPrisma.user.create({
        data: { projectId: otherProjectId, tgUserId: BigInt(515151), topicId: 970 },
      });

      expect(await userRepository.findByTgUserId(DEFAULT_PROJECT_ID, BigInt(515151))).toBeNull();
      expect(await userRepository.findByTopicId(DEFAULT_PROJECT_ID, 970)).toBeNull();
    });
  });

  describe('User Repository: contact received time', () => {
    const EARLIER = new Date('2026-01-01T10:00:00.000Z');

    it('should set contactReceivedAt when a Telegram visitor is created', async () => {
      const user = await userRepository.create({
        projectId: DEFAULT_PROJECT_ID,
        tgUserId: BigInt(212121),
        tgUsername: null,
        tgFirstName: 'Telegram',
        topicId: 910,
      });

      expect(user.contactReceivedAt).toBeInstanceOf(Date);
    });

    it('should leave contactReceivedAt empty for a web visitor without contact', async () => {
      const user = await userRepository.createWebUser({
        projectId: DEFAULT_PROJECT_ID,
        webSessionId: 'web-no-contact',
      });

      expect(user.contactReceivedAt).toBeNull();
    });

    it('should set contactReceivedAt when the first phone arrives', async () => {
      const user = await userRepository.createWebUser({
        projectId: DEFAULT_PROJECT_ID,
        webSessionId: 'web-phone',
      });

      const updated = await userRepository.updatePhone(user.id, '+79001234567');

      expect(updated.phone).toBe('+79001234567');
      expect(updated.contactReceivedAt).toBeInstanceOf(Date);
    });

    it('should keep the earlier contactReceivedAt when the phone changes', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          webSessionId: 'web-old',
          contactReceivedAt: EARLIER,
        },
      });

      const updated = await userRepository.updatePhone(user.id, '+79007654321');

      expect(updated.contactReceivedAt).toEqual(EARLIER);
    });

    it('should set contactReceivedAt when Telegram is linked to a web visitor', async () => {
      const user = await userRepository.createWebUser({
        projectId: DEFAULT_PROJECT_ID,
        webSessionId: 'web-link',
      });

      const linked = await userRepository.linkTelegramAccount(
        user.id,
        BigInt(313131),
        null,
        'Link'
      );

      expect(linked.tgUserId).toBe(BigInt(313131));
      expect(linked.contactReceivedAt).toBeInstanceOf(Date);
    });

    it('should keep the earlier contactReceivedAt when Telegram is linked', async () => {
      const user = await testPrisma.user.create({
        data: {
          projectId: DEFAULT_PROJECT_ID,
          webSessionId: 'web-had-phone',
          contactReceivedAt: EARLIER,
        },
      });

      const linked = await userRepository.linkTelegramAccount(
        user.id,
        BigInt(323232),
        null,
        'Link'
      );

      expect(linked.contactReceivedAt).toEqual(EARLIER);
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

    it('should never return internal notes in the visitor history', async () => {
      await messageRepository.createWebMessage({
        userId: testUserId,
        topicMessageId: 501,
        direction: 'SUPPORT_TO_USER',
        channel: 'WEB',
        text: 'Ответ посетителю',
      });
      await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          topicMessageId: 502,
          direction: 'SUPPORT_TO_USER',
          channel: 'WEB',
          text: '// заметка для своих',
          isInternal: true,
        },
      });

      const history = await messageRepository.getHistory(testUserId);

      expect(history.map((message) => message.text)).toEqual(['Ответ посетителю']);
    });

    it('should not find an internal note by topicMessageId', async () => {
      await testPrisma.messageMap.create({
        data: {
          userId: testUserId,
          topicMessageId: 503,
          direction: 'SUPPORT_TO_USER',
          text: '#internal заметка',
          isInternal: true,
        },
      });

      expect(await messageRepository.findByTopicMessageId(testUserId, 503)).toBeNull();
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

  describe('MessageMap Repository: delivery mark', () => {
    let testUserId: string;

    beforeEach(async () => {
      await cleanDatabase();
      const user = await testPrisma.user.create({
        data: { projectId: DEFAULT_PROJECT_ID, tgUserId: BigInt(777666555), topicId: 710 },
      });
      testUserId = user.id;
    });

    function createReply(deliveryStatus?: 'PENDING' | 'DELIVERED' | 'FAILED') {
      return messageRepository.createWebMessage({
        userId: testUserId,
        direction: 'SUPPORT_TO_USER',
        channel: 'TELEGRAM',
        text: 'Ответ',
        deliveryStatus,
      });
    }

    it('should store the mark given at creation and leave it empty otherwise', async () => {
      expect((await createReply('PENDING')).deliveryStatus).toBe('PENDING');
      expect((await createReply()).deliveryStatus).toBeNull();
    });

    it('should store a direct message that support was not shown, without a topic number', async () => {
      const record = await messageRepository.create({
        userId: testUserId,
        dmMessageId: 77,
        direction: 'USER_TO_SUPPORT',
        channel: 'TELEGRAM',
        text: 'Вопрос',
        deliveryStatus: 'FAILED',
        deliveryError: 'Forbidden: bot was kicked',
      });

      expect(record.topicMessageId).toBeNull();
      expect(record.deliveryError).toBe('Forbidden: bot was kicked');
    });

    it('should record the outcome and the topic number', async () => {
      const record = await createReply('PENDING');

      const marked = await messageRepository.recordDelivery(record.id, {
        deliveryStatus: 'DELIVERED',
        deliveryError: 'WEB: Socket closed',
        topicMessageId: 4242,
      });

      expect(marked.deliveryStatus).toBe('DELIVERED');
      expect(marked.deliveryError).toBe('WEB: Socket closed');
      expect(marked.topicMessageId).toBe(4242);
    });

    it('should let only one of two simultaneous resends take an undelivered message', async () => {
      const record = await createReply('FAILED');

      const claims = await Promise.all([
        messageRepository.claimForResend(record.id),
        messageRepository.claimForResend(record.id),
      ]);

      expect(claims.filter(Boolean)).toHaveLength(1);
      expect((await messageRepository.findById(record.id))?.deliveryStatus).toBe('PENDING');
    });

    it('should not take a delivered message for a resend', async () => {
      const record = await createReply('DELIVERED');

      expect(await messageRepository.claimForResend(record.id)).toBe(false);
    });

    it('should hide undelivered messages of both sides from the visitor history and keep the rest', async () => {
      const failed = await createReply('FAILED');
      const delivered = await createReply('DELIVERED');
      const legacy = await createReply();
      const visitorFailed = await messageRepository.createWebMessage({
        userId: testUserId,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Вопрос',
        deliveryStatus: 'FAILED',
      });

      const ids = (await messageRepository.getHistory(testUserId)).map((record) => record.id);

      expect(ids).not.toContain(failed.id);
      expect(ids).not.toContain(visitorFailed.id);
      expect(ids).toEqual(expect.arrayContaining([delivered.id, legacy.id]));
    });
  });

  describe('MessageMap Repository: media access', () => {
    const OWN_SESSION = 'media-session-own';
    const OTHER_SESSION = 'media-session-other';
    let otherProjectId: number;
    let ownUserId: string;
    let otherUserId: string;

    beforeEach(async () => {
      const otherProject = await testPrisma.project.create({
        data: {
          accountId: 1,
          name: 'Чужой проект',
          publicKey: 'pk_00000000000000000000000000000003',
        },
      });
      otherProjectId = otherProject.id;
      ownUserId = (
        await userRepository.createWebUser({
          projectId: DEFAULT_PROJECT_ID,
          webSessionId: OWN_SESSION,
        })
      ).id;
      otherUserId = (
        await userRepository.createWebUser({
          projectId: otherProjectId,
          webSessionId: OTHER_SESSION,
        })
      ).id;
    });

    function addMedia(userId: string, mediaFileId: string, isInternal = false) {
      return testPrisma.messageMap.create({
        data: { userId, direction: 'SUPPORT_TO_USER', channel: 'WEB', mediaFileId, isInternal },
      });
    }

    it('should find a visitor file only in its own project', async () => {
      const own = await addMedia(ownUserId, 'file-own');

      expect(
        (await messageRepository.findByMediaFileIdForVisitor('file-own', DEFAULT_PROJECT_ID))?.id
      ).toBe(own.id);
      expect(
        await messageRepository.findByMediaFileIdForVisitor('file-own', otherProjectId)
      ).toBeNull();
    });

    it('should not find a file of an internal note for the visitor but find it for the project', async () => {
      const note = await addMedia(ownUserId, 'file-note', true);

      expect(
        await messageRepository.findByMediaFileIdForVisitor('file-note', DEFAULT_PROJECT_ID)
      ).toBeNull();
      expect(
        (await messageRepository.findByMediaFileIdInProject('file-note', DEFAULT_PROJECT_ID))?.id
      ).toBe(note.id);
    });

    it('should find a file for the project only among its own tickets', async () => {
      await addMedia(otherUserId, 'file-other-project');

      expect(
        await messageRepository.findByMediaFileIdInProject('file-other-project', DEFAULT_PROJECT_ID)
      ).toBeNull();
      expect(
        (await messageRepository.findByMediaFileIdInProject('file-other-project', otherProjectId))
          ?.userId
      ).toBe(otherUserId);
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

  describe('Migration seed', () => {
    it('should give project 1 a public key of the common form', async () => {
      const project = await testPrisma.project.findUniqueOrThrow({ where: { id: 1 } });

      expect(project.publicKey).toMatch(PUBLIC_KEY_FORMAT);
    });

    it('should reject a public key of another form', async () => {
      await expect(
        testPrisma.project.create({ data: { accountId: 1, name: 'Ключ', publicKey: 'abc123' } })
      ).rejects.toThrow();
    });

    it('should keep service_settings to a single row', async () => {
      await expect(testPrisma.serviceSettings.create({ data: { id: 2 } })).rejects.toThrow();
    });

    it('should reject a Telegram username with @ or capitals', async () => {
      await expect(
        testPrisma.account.create({ data: { tgUsername: '@Viktor' } })
      ).rejects.toThrow();
    });
  });

  describe('Service settings', () => {
    it('should save texts and substitutions into the single row', async () => {
      await serviceSettingsRepository.save({
        texts: { welcome: 'Привет, {name}' },
        substitutions: { service: 'Чат' },
      });

      const settings = await serviceSettingsRepository.get();
      expect(settings?.texts).toEqual({ welcome: 'Привет, {name}' });
      expect(settings?.substitutions).toEqual({ service: 'Чат' });
      expect(await testPrisma.serviceSettings.count()).toBe(1);
    });

    it('should list the texts of every project', async () => {
      const own = await testPrisma.project.create({
        data: { accountId: 1, name: 'Свой', publicKey: `pk_${'a'.repeat(32)}`, texts: { welcome: 'Свой' } },
      });

      const all = await projectRepository.findAllTexts();

      expect(all).toContainEqual({ id: own.id, texts: { welcome: 'Свой' } });
      expect(all).toContainEqual({ id: DEFAULT_PROJECT_ID, texts: null });
    });
  });

  describe('cleanDatabase', () => {
    it('should remove project 1 connection, domains and log and reset service settings', async () => {
      await testPrisma.telegramConnection.create({
        data: {
          projectId: 1,
          botId: BigInt(777),
          botUsername: 'test_bot',
          botTokenEncrypted: 'encrypted',
          webhookSecret: 'secret',
        },
      });
      await testPrisma.projectDomain.create({ data: { projectId: 1, domain: 'example.com' } });
      await testPrisma.projectEvent.create({
        data: { projectId: 1, severity: 'INFO', kind: 'BOT', code: 'TEST', message: 'Запись' },
      });
      await testPrisma.serviceSettings.update({
        where: { id: 1 },
        data: { texts: { greeting: 'Привет' }, substitutions: { site: 'example.com' } },
      });

      await cleanDatabase();

      expect(await testPrisma.telegramConnection.count()).toBe(0);
      expect(await testPrisma.projectDomain.count()).toBe(0);
      expect(await testPrisma.projectEvent.count()).toBe(0);
      const settings = await testPrisma.serviceSettings.findMany();
      expect(settings).toHaveLength(1);
      expect(settings[0]?.texts).toBeNull();
      expect(settings[0]?.substitutions).toBeNull();
    });
  });

  describe('project event retention', () => {
    it('should delete project events older than 30 days', async () => {
      const now = new Date('2026-12-11T12:00:00Z');
      await testPrisma.projectEvent.createMany({ data: [
        { projectId: DEFAULT_PROJECT_ID, severity: 'ERROR', kind: 'DELIVERY', code: 'OLD', message: 'Старая запись', lastOccurredAt: new Date('2026-11-10T12:00:00Z') },
        { projectId: DEFAULT_PROJECT_ID, severity: 'INFO', kind: 'BOT', code: 'NEW', message: 'Новая запись', lastOccurredAt: new Date('2026-11-12T12:00:00Z') },
      ] });

      expect(await projectEventRepository.deleteOlderThan(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000))).toBe(1);
      expect((await testPrisma.projectEvent.findMany()).map((row) => row.code)).toEqual(['NEW']);
    });
  });
});
