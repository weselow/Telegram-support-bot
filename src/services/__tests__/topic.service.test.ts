import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { Api } from 'grammy';
import type { User } from '../../generated/prisma/client.js';
import {
  openSupportTicket,
  openTopicForVisitor,
  sendTicketCard,
  topicLockKey,
  updateTicketCard,
  type OpenSupportTicketOptions,
} from '../topic.service.js';
import type { SupportDesk } from '../support-desk.js';

vi.mock('../../config/sentry.js', () => ({ captureError: vi.fn() }));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../lock.service.js', () => ({
  acquireLock: vi.fn(),
  releaseLock: vi.fn(),
}));

vi.mock('../sla.service.js', () => ({
  startSlaTimers: vi.fn(),
}));

vi.mock('../../db/repositories/user.repository.js', () => ({
  userRepository: {
    updateCardMessageId: vi.fn(),
    findById: vi.fn(),
    updateTopicId: vi.fn(),
  },
}));

// Настройки проекта собираются настоящим кодом; заглушена только база
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

const PROJECT_GROUP_ID = -1009876543210;

// Без зоны в проекте берётся зона по умолчанию из config/settings.json
const TIME_ZONE = 'Europe/Saratov';

function buildVisitor(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    projectId: 1,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: 'session-123',
    topicId: null,
    cardMessageId: null,
    status: 'NEW',
    phone: null,
    sourceUrl: null,
    sourceCity: null,
    sourceIp: null,
    createdAt: new Date('2026-07-30T12:39:41Z'),
    updatedAt: new Date('2026-07-30T12:39:41Z'),
    ...overrides,
  };
}

describe('topic.service', () => {
  let api: { createForumTopic: Mock; sendMessage: Mock; pinChatMessage: Mock; editMessageText: Mock };

  let findProject: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();

    findProject = (await import('../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue({ id: 1, timezone: null });

    api = {
      createForumTopic: vi.fn().mockResolvedValue({ message_thread_id: 200 }),
      sendMessage: vi.fn().mockResolvedValue({ message_id: 500 }),
      pinChatMessage: vi.fn().mockResolvedValue(true),
      editMessageText: vi.fn().mockResolvedValue(true),
    };
  });

  /** Стол поддержки проекта посетителя: группа берётся с него, а не из окружения */
  function desk(): SupportDesk {
    return { api: api as unknown as Api, projectId: 1, groupId: PROJECT_GROUP_ID };
  }

  function sentCardText(): string {
    return api.sendMessage.mock.calls[0]?.[1] as string;
  }

  function editedCardText(): string {
    return api.editMessageText.mock.calls[0]?.[2] as string;
  }

  it.each([
    [999n, 'Иван', null, 'Иван (999)', 'topic:tg:999'],
    [null, null, 'session-123456', 'Web: session-', 'topic:user-1'],
  ])('should open a topic for an existing visitor with channel name %s', async (tgUserId, tgFirstName, webSessionId, topicName, lockKey) => {
    const { userRepository } = await import('../../db/repositories/user.repository.js');
    const { acquireLock, releaseLock } = await import('../lock.service.js');
    vi.mocked(acquireLock).mockResolvedValue('lock-token');
    const visitor = buildVisitor({ tgUserId, tgFirstName, webSessionId, sourceUrl: 'https://example.com', sourceCity: 'Саратов', sourceIp: '192.0.2.1' });
    vi.mocked(userRepository.findById).mockResolvedValue(visitor);
    vi.mocked(userRepository.updateTopicId).mockResolvedValue({ ...visitor, topicId: 200 });
    vi.mocked(userRepository.updateCardMessageId).mockResolvedValue({ ...visitor, topicId: 200, cardMessageId: 500 });

    const result = await openTopicForVisitor(desk(), visitor);

    expect(acquireLock).toHaveBeenCalledWith(lockKey);
    expect(releaseLock).toHaveBeenCalledWith(lockKey, 'lock-token');
    expect(userRepository.findById).toHaveBeenCalledWith(visitor.id);
    expect(userRepository.updateTopicId).toHaveBeenCalledWith(visitor.id, 200);
    expect(api.createForumTopic).toHaveBeenCalledWith(PROJECT_GROUP_ID, topicName);
    expect(sentCardText()).toContain('https://example.com');
    expect(sentCardText()).toContain('<code>192.0.2.1</code> (Саратов)');
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(result.topicId).toBe(200);
  });

  describe('topicLockKey', () => {
    it('should use the Telegram id when the visitor has a linked account', () => {
      expect(topicLockKey({ id: 'user-1', tgUserId: 999n })).toBe('tg:999');
    });

    it('should use the visitor id when no Telegram account is linked', () => {
      expect(topicLockKey({ id: 'user-1', tgUserId: null })).toBe('user-1');
    });
  });

  describe('sendTicketCard', () => {
    it('should send the card as HTML', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: 'Web User' },
        TIME_ZONE
      );

      expect(api.sendMessage.mock.calls[0]?.[2]).toMatchObject({ parse_mode: 'HTML' });
    });

    it('should keep a source url with underscores unchanged', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: 'Web User' },
        TIME_ZONE,
        { sourceUrl: 'https://shop.example.com/catalog/dell_poweredge_r740' }
      );

      expect(sentCardText()).toContain(
        '🔗 Источник: https://shop.example.com/catalog/dell_poweredge_r740'
      );
    });

    it('should show a cyrillic source domain instead of its ascii form', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: 'Web User' },
        TIME_ZONE,
        {
          sourceUrl:
            'https://xn----1-eddldb4czbcgk3p.xn--p1ai/%D1%83%D1%81%D0%BB%D1%83%D0%B3%D0%B8/',
        }
      );

      expect(sentCardText()).toContain('🔗 Источник: https://сервер-для-1с.рф/услуги/');
    });

    it('should escape html special characters in the source url', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: 'Web User' },
        TIME_ZONE,
        { sourceUrl: 'https://shop.example.com/search?q=<b>&size=10' }
      );

      expect(sentCardText()).toContain(
        '🔗 Источник: https://shop.example.com/search?q=&lt;b&gt;&amp;size=10'
      );
    });

    it('should escape html special characters in the user name', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: '<script>alert(1)</script>', username: 'a<b' },
        TIME_ZONE
      );

      expect(sentCardText()).toContain('👤 Пользователь: &lt;script&gt;alert(1)&lt;/script&gt;');
      expect(sentCardText()).toContain('👤 Username: @a&lt;b');
    });

    it('should render the ip as inline code', async () => {
      await sendTicketCard(
        desk(),
        10,
        'user-1',
        { displayName: 'Web User' },
        TIME_ZONE,
        { sourceIp: '95.104.176.112', sourceCity: 'Саратов' }
      );

      expect(sentCardText()).toContain('🌐 IP: <code>95.104.176.112</code> (Саратов)');
    });
  });

  describe('updateTicketCard', () => {
    it('should edit the card as HTML', async () => {
      const visitor = buildVisitor({
        sourceUrl: 'https://shop.example.com/catalog/dell_poweredge_r740',
      });

      await updateTicketCard(desk(), 500, visitor, 'IN_PROGRESS');

      const [chatId, messageId, , options] = api.editMessageText.mock.calls[0] as [
        number,
        number,
        string,
        { parse_mode: string },
      ];
      expect(chatId).toBe(PROJECT_GROUP_ID);
      expect(messageId).toBe(500);
      expect(options).toMatchObject({ parse_mode: 'HTML' });
      expect(editedCardText()).toContain(
        '🔗 Источник: https://shop.example.com/catalog/dell_poweredge_r740'
      );
    });

    it('should print creation time in the default timezone when the project has none', async () => {
      await updateTicketCard(desk(), 500, buildVisitor(), 'NEW');

      expect(editedCardText()).toContain('📅 Создан: 30.07.2026, 16:39:41 (UTC+4)');
    });

    it('should print creation time in the timezone of the project of the visitor', async () => {
      findProject.mockResolvedValue({ id: 2, timezone: 'Europe/Moscow' });

      await updateTicketCard(desk(), 500, buildVisitor({ projectId: 2 }), 'NEW');

      expect(findProject).toHaveBeenCalledWith(2);
      expect(editedCardText()).toContain('📅 Создан: 30.07.2026, 15:39:41 (UTC+3)');
    });

    it('should show a web visitor under the same name as the new card', async () => {
      await updateTicketCard(desk(), 500, buildVisitor(), 'CLOSED');

      expect(editedCardText()).toContain('👤 Пользователь: Web User');
      expect(editedCardText()).not.toContain('Username');
    });

    it('should show the Telegram name and username of the visitor', async () => {
      const visitor = buildVisitor({ tgUserId: 777n, tgFirstName: 'Иван', tgUsername: 'ivan' });

      await updateTicketCard(desk(), 500, visitor, 'IN_PROGRESS');

      expect(editedCardText()).toContain('👤 Пользователь: Иван');
      expect(editedCardText()).toContain('👤 Username: @ivan');
    });

    it('should keep the phone, the city and the ip of the visitor on the card', async () => {
      const visitor = buildVisitor({
        phone: '+79001234567',
        sourceIp: '95.104.176.112',
        sourceCity: 'Саратов',
      });

      await updateTicketCard(desk(), 500, visitor, 'IN_PROGRESS');

      expect(editedCardText()).toContain('📱 Телефон: +79001234567');
      expect(editedCardText()).toContain('🌐 IP: <code>95.104.176.112</code> (Саратов)');
    });

    it('should show the new status and the buttons for it', async () => {
      await updateTicketCard(desk(), 500, buildVisitor(), 'WAITING_CLIENT');

      const [, , , options] = api.editMessageText.mock.calls[0] as [
        string,
        number,
        string,
        { reply_markup: { inline_keyboard: { callback_data: string }[][] } },
      ];
      const buttons = options.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
      expect(buttons).toEqual(['status:IN_PROGRESS:user-1', 'status:CLOSED:user-1']);
    });
  });

  describe('openSupportTicket', () => {
    let acquireLock: Mock;
    let releaseLock: Mock;
    let startSlaTimers: Mock;
    let updateCardMessageId: Mock;
    let findVisitor: Mock<() => Promise<User | null>>;
    let saveTopic: Mock<(topicId: number) => Promise<User>>;

    const savedVisitor = buildVisitor({ topicId: 200 });
    const openedVisitor = buildVisitor({ topicId: 200, cardMessageId: 500 });

    function options(overrides: Partial<OpenSupportTicketOptions> = {}): OpenSupportTicketOptions {
      return {
        visitorKey: 'user-1',
        topicName: 'Web: session-',
        findVisitor,
        saveTopic,
        ...overrides,
      };
    }

    beforeEach(async () => {
      const lockService = await import('../lock.service.js');
      acquireLock = lockService.acquireLock as Mock;
      releaseLock = lockService.releaseLock as Mock;
      const slaService = await import('../sla.service.js');
      startSlaTimers = slaService.startSlaTimers as Mock;
      const userRepo = await import('../../db/repositories/user.repository.js');
      updateCardMessageId = userRepo.userRepository.updateCardMessageId as Mock;

      acquireLock.mockResolvedValue('lock-token');
      updateCardMessageId.mockResolvedValue(openedVisitor);
      findVisitor = vi.fn<() => Promise<User | null>>().mockResolvedValue(buildVisitor());
      saveTopic = vi.fn<(topicId: number) => Promise<User>>().mockResolvedValue(savedVisitor);
    });

    it('should create the topic under the name given by the channel', async () => {
      await openSupportTicket(desk(), options({ topicName: 'Иван (777)' }));

      expect(api.createForumTopic).toHaveBeenCalledWith(PROJECT_GROUP_ID, 'Иван (777)');
    });

    it('should create the topic and pin the card in the group of the project desk', async () => {
      await openSupportTicket(desk(), options());

      expect(api.createForumTopic.mock.calls[0]?.[0]).toBe(PROJECT_GROUP_ID);
      expect(api.sendMessage.mock.calls[0]?.[0]).toBe(PROJECT_GROUP_ID);
      expect(api.pinChatMessage).toHaveBeenCalledWith(PROJECT_GROUP_ID, 500);
    });

    it('should save the topic number before sending the card', async () => {
      await openSupportTicket(desk(), options());

      expect(saveTopic).toHaveBeenCalledWith(200);
      const saveOrder = saveTopic.mock.invocationCallOrder[0] ?? 0;
      const cardOrder = api.sendMessage.mock.invocationCallOrder[0] ?? 0;
      expect(saveOrder).toBeLessThan(cardOrder);
    });

    it('should send the card into the new topic with buttons for the saved visitor', async () => {
      await openSupportTicket(
        desk(),
        options({ card: { sourceUrl: 'https://shop.example.com/', sourceIp: '95.104.176.112' } })
      );

      const [chatId, text, sendOptions] = api.sendMessage.mock.calls[0] as [
        number,
        string,
        { message_thread_id: number; reply_markup: { inline_keyboard: { callback_data: string }[][] } },
      ];
      expect(chatId).toBe(PROJECT_GROUP_ID);
      expect(sendOptions.message_thread_id).toBe(200);
      expect(sendOptions.reply_markup.inline_keyboard.flat()[0]?.callback_data).toBe(
        'status:IN_PROGRESS:user-1'
      );
      expect(text).toContain('🔗 Источник: https://shop.example.com/');
      expect(text).toContain('🌐 IP: <code>95.104.176.112</code>');
    });

    it('should print the time of a new card in the timezone of the project of the visitor', async () => {
      findProject.mockResolvedValue({ id: 2, timezone: 'Asia/Yekaterinburg' });
      saveTopic.mockResolvedValue(buildVisitor({ projectId: 2, topicId: 200 }));

      await openSupportTicket(desk(), options());

      expect(findProject).toHaveBeenCalledWith(2);
      expect(sentCardText()).toMatch(/📅 Создан: .*\(UTC\+5\)/);
    });

    it('should send the card in the default timezone and report the error when the project cannot be read', async () => {
      const failure = new Error('database is down');
      findProject.mockRejectedValue(failure);

      await openSupportTicket(desk(), options());

      expect(sentCardText()).toMatch(/📅 Создан: .*\(UTC\+4\)/);
      expect(startSlaTimers).toHaveBeenCalledTimes(1);
      const { logger } = await import('../../utils/logger.js');
      const { captureError } = await import('../../config/sentry.js');
      expect(logger.warn).toHaveBeenCalled();
      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ action: 'openSupportTicket.cardTimeZone', projectId: 1 })
      );
    });

    it('should show a web visitor on the card by a neutral name', async () => {
      await openSupportTicket(desk(), options());

      expect(sentCardText()).toContain('👤 Пользователь: Web User');
    });

    it('should show a Telegram visitor on the card by name and username', async () => {
      saveTopic.mockResolvedValue(
        buildVisitor({ topicId: 200, tgUserId: 777n, tgFirstName: 'Иван', tgUsername: 'ivan' })
      );

      await openSupportTicket(desk(), options());

      expect(sentCardText()).toContain('👤 Пользователь: Иван');
      expect(sentCardText()).toContain('👤 Username: @ivan');
    });

    it('should remember the card number so the card can be updated later', async () => {
      await openSupportTicket(desk(), options());

      expect(updateCardMessageId).toHaveBeenCalledWith('user-1', 500);
    });

    it('should start SLA timers for the new topic', async () => {
      await openSupportTicket(desk(), options());

      expect(startSlaTimers).toHaveBeenCalledWith('user-1', 200);
    });

    it('should return the visitor with the topic and the card number', async () => {
      const result = await openSupportTicket(desk(), options());

      expect(result).toEqual({ visitor: openedVisitor, topicId: 200, created: true });
    });

    it('should reuse the topic opened by a parallel request', async () => {
      const parallel = buildVisitor({ topicId: 300, cardMessageId: 600 });
      findVisitor.mockResolvedValue(parallel);

      const result = await openSupportTicket(desk(), options());

      expect(result).toEqual({ visitor: parallel, topicId: 300, created: false });
      expect(api.createForumTopic).not.toHaveBeenCalled();
      expect(saveTopic).not.toHaveBeenCalled();
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect(startSlaTimers).not.toHaveBeenCalled();
    });

    it('should open the ticket when the visitor is not in the database yet', async () => {
      findVisitor.mockResolvedValue(null);

      const result = await openSupportTicket(desk(), options());

      expect(result.created).toBe(true);
      expect(api.createForumTopic).toHaveBeenCalledTimes(1);
    });

    it('should re-read the visitor only after taking the lock', async () => {
      await openSupportTicket(desk(), options());

      expect(acquireLock).toHaveBeenCalledWith('topic:user-1');
      const lockOrder = acquireLock.mock.invocationCallOrder[0] ?? 0;
      const readOrder = findVisitor.mock.invocationCallOrder[0] ?? 0;
      expect(lockOrder).toBeLessThan(readOrder);
    });

    it('should release the lock after the ticket is opened', async () => {
      await openSupportTicket(desk(), options());

      expect(releaseLock).toHaveBeenCalledWith('topic:user-1', 'lock-token');
      const slaOrder = startSlaTimers.mock.invocationCallOrder[0] ?? 0;
      const releaseOrder = releaseLock.mock.invocationCallOrder[0] ?? 0;
      expect(slaOrder).toBeLessThan(releaseOrder);
    });

    it('should release the lock when the parallel request already opened the ticket', async () => {
      findVisitor.mockResolvedValue(buildVisitor({ topicId: 300 }));

      await openSupportTicket(desk(), options());

      expect(releaseLock).toHaveBeenCalledWith('topic:user-1', 'lock-token');
    });

    it('should release the lock and pass the error on when the topic cannot be created', async () => {
      api.createForumTopic.mockRejectedValue(new Error('Telegram down'));

      await expect(openSupportTicket(desk(), options())).rejects.toThrow(
        'Telegram down'
      );
      expect(releaseLock).toHaveBeenCalledWith('topic:user-1', 'lock-token');
      expect(saveTopic).not.toHaveBeenCalled();
    });

    it('should still open the ticket once when the lock is unavailable', async () => {
      acquireLock.mockResolvedValue(null);

      const result = await openSupportTicket(desk(), options());

      expect(result.created).toBe(true);
      expect(findVisitor).toHaveBeenCalledTimes(1);
      expect(api.createForumTopic).toHaveBeenCalledTimes(1);
      expect(releaseLock).not.toHaveBeenCalled();
    });

    it('should not create a second topic when the lock is unavailable but the topic exists', async () => {
      acquireLock.mockResolvedValue(null);
      findVisitor.mockResolvedValue(buildVisitor({ topicId: 300 }));

      const result = await openSupportTicket(desk(), options());

      expect(result.created).toBe(false);
      expect(api.createForumTopic).not.toHaveBeenCalled();
    });

    it('should open one topic for two simultaneous requests of the same visitor', async () => {
      // Настоящая очередь блокировки: второй ждёт, пока первый её не отпустит
      let stored: User = buildVisitor();
      let held: Promise<void> | null = null;
      let release: () => void = () => undefined;
      acquireLock.mockImplementation(async () => {
        while (held) {
          await held;
        }
        held = new Promise<void>((resolve) => {
          release = resolve;
        });
        return 'lock-token';
      });
      releaseLock.mockImplementation(() => {
        held = null;
        release();
        return Promise.resolve();
      });
      findVisitor.mockImplementation(() => Promise.resolve(stored));
      saveTopic.mockImplementation((topicId) => {
        stored = buildVisitor({ topicId });
        return Promise.resolve(stored);
      });

      const results = await Promise.all([
        openSupportTicket(desk(), options()),
        openSupportTicket(desk(), options()),
      ]);

      expect(api.createForumTopic).toHaveBeenCalledTimes(1);
      expect(results.map((r) => r.created).sort()).toEqual([false, true]);
      expect(results.map((r) => r.topicId)).toEqual([200, 200]);
    });
  });
});
