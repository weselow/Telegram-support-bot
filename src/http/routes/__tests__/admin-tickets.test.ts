import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Account, MessageMap, Project, User } from '../../../generated/prisma/client.js';
import type { TicketRow } from '../../../db/repositories/user.repository.js';

const { env } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'test' as const,
    SERVICE_BOT_USERNAME: 'service_bot',
    SERVICE_OWNER_TG_IDS: [111n],
  },
}));

vi.mock('../../../config/env.js', () => ({ env }));
vi.mock('../../../config/sentry.js', () => ({ captureError: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../services/admin-session.service.js', () => ({
  ADMIN_SESSION_TTL_SECONDS: 60,
  touchAdminSession: vi.fn(),
  deleteAdminSession: vi.fn(),
}));
vi.mock('../../../db/repositories/account.repository.js', () => ({
  normalizeTgUsername: (name: string) => name.toLowerCase(),
  accountRepository: { findById: vi.fn() },
}));
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    findById: vi.fn(),
    findWithLinksByAccountId: vi.fn(),
    findWithLinksById: vi.fn(),
    createWithinLimit: vi.fn(),
    deleteWithTickets: vi.fn(),
    updateWidgetSettings: vi.fn(),
  },
}));
vi.mock('../../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
  stopProjectBot: vi.fn(),
}));
vi.mock('../../../services/bot-info.service.js', () => ({
  forgetProjectBotInfo: vi.fn(),
  getBotInfo: vi.fn(),
  botAvatarUrl: (key?: string) =>
    key ? `/api/chat/bot-avatar?key=${key}` : '/api/chat/bot-avatar',
}));
vi.mock('../../utils/widget-project.js', () => ({ forgetWidgetProject: vi.fn() }));
vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: {
    countOpenByProject: vi.fn(),
    findLeadPage: vi.fn(),
    findLeadsForExport: vi.fn(),
    setLeadHandled: vi.fn(),
    findTicketPage: vi.fn(),
    findTicketInProject: vi.fn(),
  },
}));
vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: {
    findAdminHistory: vi.fn(),
    countUndeliveredByUsers: vi.fn(),
    countFailedInProject: vi.fn(),
  },
}));
vi.mock('../../../services/resend.service.js', () => ({ resendMessage: vi.fn() }));
vi.mock('../../../services/project-settings.service.js', () => ({
  getProjectSettings: vi.fn(),
}));
vi.mock('../../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));
vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../services/rate-limit.service.js', () => ({ checkKeyRateLimit: vi.fn() }));

import { adminRoutes } from '../admin/index.js';
import { touchAdminSession } from '../../../services/admin-session.service.js';
import { accountRepository } from '../../../db/repositories/account.repository.js';
import { projectRepository } from '../../../db/repositories/project.repository.js';
import { userRepository } from '../../../db/repositories/user.repository.js';
import { messageRepository } from '../../../db/repositories/message.repository.js';
import { resendMessage } from '../../../services/resend.service.js';
import { getProjectSettings } from '../../../services/project-settings.service.js';
import { captureError } from '../../../config/sentry.js';

function account(overrides: Partial<Account>): Account {
  return {
    id: 4,
    tgUserId: 555n,
    tgUsername: 'owner_name',
    name: 'Иван',
    status: 'APPROVED',
    requestSite: null,
    requestNote: null,
    lastLoginAt: null,
    projectLimit: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

function project(overrides: Partial<Project>): Project {
  return {
    id: 10,
    accountId: 4,
    name: 'Мебель Дом',
    publicKey: 'pk_00000000000000000000000000000000',
    timezone: null,
    allowAnyOrigin: false,
    slaFirstReminderMinutes: null,
    slaSecondReminderMinutes: null,
    slaEscalationMinutes: null,
    autocloseDays: null,
    escalationTgUserId: null,
    widgetSettings: null,
    texts: null,
    wizardSteps: null,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    ...overrides,
  };
}

/** Аккаунты по номеру; cookie сессии — 'tok-<номер>' */
let accounts: Map<number, Account>;

function cookieOf(accountId: number): Record<string, string> {
  return { cookie: `admin_session=tok-${String(accountId)}` };
}

function ticket(overrides: Partial<User> = {}, first: string | null = 'Где мой заказ?', count = 2): TicketRow {
  return {
    id: 'u-1',
    projectId: 10,
    tgUserId: null,
    tgUsername: null,
    tgFirstName: null,
    webSessionId: 'ws-1',
    topicId: 7,
    cardMessageId: null,
    status: 'NEW',
    phone: null,
    sourceUrl: 'https://mebel-dom.example/kuhni',
    sourceCity: null,
    sourceIp: null,
    contactReceivedAt: null,
    leadHandledAt: null,
    createdAt: new Date('2026-12-10T11:00:00Z'),
    updatedAt: new Date('2026-12-10T11:05:00Z'),
    ...overrides,
    messages: first === null ? [] : [{ text: first }],
    _count: { messages: count },
  };
}

function message(overrides: Partial<MessageMap> = {}): MessageMap {
  return {
    id: 'm-1',
    userId: 'u-1',
    dmMessageId: null,
    topicMessageId: 11,
    direction: 'USER_TO_SUPPORT',
    channel: 'WEB',
    text: 'Где мой заказ?',
    mediaFileId: null,
    mediaType: null,
    mediaDuration: null,
    deliveryStatus: 'DELIVERED',
    deliveryError: null,
    deliveryStartedAt: null,
    isInternal: false,
    authorTgUserId: null,
    authorName: null,
    createdAt: new Date('2026-12-10T11:00:00Z'),
    ...overrides,
  };
}

describe('admin-tickets', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    accounts = new Map([
      [4, account({})],
      [6, account({ id: 6, tgUserId: 111n, status: 'APPROVED' })],
    ]);
    vi.mocked(touchAdminSession).mockImplementation((token) =>
      Promise.resolve(Number(token.replace('tok-', '')))
    );
    vi.mocked(accountRepository.findById).mockImplementation((id) =>
      Promise.resolve(accounts.get(id) ?? null)
    );
    vi.mocked(projectRepository.findById).mockImplementation((id) =>
      Promise.resolve(
        id === 10 ? project({}) : id === 20 ? project({ id: 20, accountId: 6 }) : null
      )
    );
    vi.mocked(messageRepository.countUndeliveredByUsers).mockResolvedValue(new Map());
    vi.mocked(messageRepository.countFailedInProject).mockResolvedValue(0);
    app = Fastify();
    await app.register(adminRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET tickets', () => {
    it('should return only tickets of the project with delivery and counts', async () => {
      vi.mocked(userRepository.findTicketPage).mockResolvedValue({
        rows: [
          ticket({}, 'Привет', 3),
          ticket({ id: 'u-2', tgUserId: 9007199254740993n, tgUsername: 'dasha', tgFirstName: 'Даша' }),
        ],
        total: 2,
      });
      vi.mocked(messageRepository.countUndeliveredByUsers).mockResolvedValue(
        new Map([['u-2', { failed: 1, pending: 0 }]])
      );
      vi.mocked(messageRepository.countFailedInProject).mockResolvedValue(1);

      const response = await app.inject({ url: '/api/admin/projects/10/tickets', headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      const { data } = response.json<{ data: { tickets: Record<string, unknown>[] } & Record<string, unknown> }>();
      expect(data).toMatchObject({ total: 2, page: 1, pageSize: 20, undelivered: 1 });
      expect(data.tickets[0]).toEqual({
        id: 'u-1',
        name: null,
        phone: null,
        tgUserId: null,
        tgUsername: null,
        sourceUrl: 'https://mebel-dom.example/kuhni',
        status: 'NEW',
        firstMessage: 'Привет',
        messageCount: 3,
        delivery: 'delivered',
        createdAt: '2026-12-10T11:00:00.000Z',
      });
      expect(data.tickets[1]).toMatchObject({ tgUserId: '9007199254740993', delivery: 'failed' });
      expect(userRepository.findTicketPage).toHaveBeenCalledWith(
        10,
        { search: '', status: 'all', undeliveredOnly: false },
        { skip: 0, take: 20 }
      );
    });

    it('should filter undelivered tickets by state, search and page', async () => {
      vi.mocked(userRepository.findTicketPage).mockResolvedValue({ rows: [], total: 0 });

      const response = await app.inject({
        url: '/api/admin/projects/10/tickets?q=%20стол%20&status=CLOSED&undelivered=1&page=3',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(200);
      expect(userRepository.findTicketPage).toHaveBeenCalledWith(
        10,
        { search: 'стол', status: 'CLOSED', undeliveredOnly: true },
        { skip: 40, take: 20 }
      );
    });

    it('should show a ticket in progress delivering as pending', async () => {
      vi.mocked(userRepository.findTicketPage).mockResolvedValue({ rows: [ticket()], total: 1 });
      vi.mocked(messageRepository.countUndeliveredByUsers).mockResolvedValue(
        new Map([['u-1', { failed: 0, pending: 1 }]])
      );

      const response = await app.inject({ url: '/api/admin/projects/10/tickets', headers: cookieOf(4) });

      expect(response.json<{ data: { tickets: { delivery: string }[] } }>().data.tickets[0]?.delivery).toBe('pending');
    });

    it.each([
      ['status=old'],
      ['page=0'],
      ['page=10001'],
      ['page=abc'],
      ['undelivered=yes'],
      ['q=' + 'x'.repeat(101)],
      ['q=a&q=b'],
    ])('should refuse a bad query %s with 400', async (query) => {
      const response = await app.inject({
        url: `/api/admin/projects/10/tickets?${query}`,
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(400);
      expect(userRepository.findTicketPage).not.toHaveBeenCalled();
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: '/api/admin/projects/20/tickets', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(userRepository.findTicketPage).not.toHaveBeenCalled();
    });

    it('should answer 401 without a session', async () => {
      const response = await app.inject({ url: '/api/admin/projects/10/tickets' });

      expect(response.statusCode).toBe(401);
    });

    it('should answer 500 and report when the database fails', async () => {
      vi.mocked(userRepository.findTicketPage).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ url: '/api/admin/projects/10/tickets', headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalled();
    });
  });

  describe('GET ticket', () => {
    it('should show internal notes only in the owner history, marked as internal', async () => {
      vi.mocked(userRepository.findTicketInProject).mockResolvedValue(ticket());
      vi.mocked(messageRepository.findAdminHistory).mockResolvedValue([
        message(),
        message({
          id: 'm-2',
          direction: 'SUPPORT_TO_USER',
          text: '// склад: будет после 16:00',
          isInternal: true,
          authorName: 'Ольга',
          deliveryStatus: null,
        }),
        message({
          id: 'm-3',
          text: '',
          mediaFileId: 'file/1',
          mediaType: 'PHOTO',
          deliveryStatus: 'FAILED',
          deliveryError: 'TOPIC: no_topic',
        }),
      ]);
      vi.mocked(messageRepository.countUndeliveredByUsers).mockResolvedValue(
        new Map([['u-1', { failed: 1, pending: 0 }]])
      );

      const response = await app.inject({ url: '/api/admin/projects/10/tickets/u-1', headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      const { data } = response.json<{
        data: { ticket: Record<string, unknown>; messages: Record<string, unknown>[]; truncated: boolean };
      }>();
      expect(data.ticket).toMatchObject({ id: 'u-1', delivery: 'failed', hasTopic: true, messageCount: 2 });
      expect(data.messages.map((m) => m.isInternal)).toEqual([false, true, false]);
      expect(data.messages[1]).toMatchObject({
        authorName: 'Ольга',
        delivery: 'delivered',
        deliveryStartedAt: null,
      });
      expect(data.messages[2]).toMatchObject({
        text: '',
        mediaType: 'PHOTO',
        mediaUrl: '/api/admin/projects/10/media/file%2F1',
        delivery: 'failed',
        deliveryError: 'TOPIC: no_topic',
      });
      expect(data.truncated).toBe(false);
      expect(userRepository.findTicketInProject).toHaveBeenCalledWith(10, 'u-1');
    });

    it('should not show a ticket of another project by its id', async () => {
      vi.mocked(userRepository.findTicketInProject).mockResolvedValue(null);

      const response = await app.inject({ url: '/api/admin/projects/10/tickets/u-foreign', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'TICKET_NOT_FOUND' } });
      expect(messageRepository.findAdminHistory).not.toHaveBeenCalled();
    });

    it('should answer 404 for a project of another account by its direct address', async () => {
      const response = await app.inject({ url: '/api/admin/projects/20/tickets/u-1', headers: cookieOf(4) });

      expect(response.statusCode).toBe(404);
      expect(userRepository.findTicketInProject).not.toHaveBeenCalled();
    });

    it('should refuse a ticket number that is too long', async () => {
      const response = await app.inject({
        url: `/api/admin/projects/10/tickets/${'x'.repeat(65)}`,
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(404);
      expect(userRepository.findTicketInProject).not.toHaveBeenCalled();
    });
  });

  describe('POST resend', () => {
    const url = '/api/admin/projects/10/messages/m-1/resend';

    it('should resend a failed message', async () => {
      vi.mocked(resendMessage).mockResolvedValue({ status: 'delivered', record: message() });

      const response = await app.inject({ method: 'POST', url, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        success: true,
        data: { status: 'delivered', message: { id: 'm-1', delivery: 'delivered' } },
      });
      expect(resendMessage).toHaveBeenCalledWith(10, 'm-1');
    });

    it('should answer 200 with the reason when the resend failed again', async () => {
      vi.mocked(resendMessage).mockResolvedValue({
        status: 'failed',
        record: message({ deliveryStatus: 'FAILED', deliveryError: 'TOPIC: Forbidden: bot was kicked' }),
      });

      const response = await app.inject({ method: 'POST', url, headers: cookieOf(4) });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        data: { status: 'failed', message: { delivery: 'failed', deliveryError: 'TOPIC: Forbidden: bot was kicked' } },
      });
    });

    it.each([
      ['not_failed', 409, 'MESSAGE_NOT_FAILED'],
      ['not_restorable', 409, 'MESSAGE_NOT_RESTORABLE'],
      ['not_found', 404, 'MESSAGE_NOT_FOUND'],
    ] as const)('should answer %s with %i', async (reason, status, code) => {
      vi.mocked(resendMessage).mockResolvedValue({ status: 'skipped', reason });

      const response = await app.inject({ method: 'POST', url, headers: cookieOf(4) });

      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ error: { code } });
    });

    it('should not resend a message of another project', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/admin/projects/20/messages/m-1/resend',
        headers: cookieOf(4),
      });

      expect(response.statusCode).toBe(404);
      expect(resendMessage).not.toHaveBeenCalled();
    });

    it('should answer 500 and report when the resend throws', async () => {
      vi.mocked(resendMessage).mockRejectedValue(new Error('db down'));

      const response = await app.inject({ method: 'POST', url, headers: cookieOf(4) });

      expect(response.statusCode).toBe(500);
      expect(captureError).toHaveBeenCalled();
    });
  });
});
