import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../../db/__tests__/test-client.js';
import type { User } from '../../../generated/prisma/client.js';
import type { BotContext } from '../../context.js';

const registry = vi.hoisted(() => ({ bots: new Map<number, { api: unknown }>() }));

vi.mock('../../bot-registry.js', () => ({
  getProjectBot: (projectId: number) => registry.bots.get(projectId) ?? null,
  getSupportDesk: () => null,
}));

// Веб-сокет посетителя: кому из посетителей ушёл ответ в виджет
vi.mock('../../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn().mockReturnValue(true),
}));

// Таймеры SLA живут в Redis и к изоляции ответа не относятся
vi.mock('../../../services/sla.service.js', () => ({
  cancelAllSlaTimers: vi.fn().mockResolvedValue(undefined),
  startSlaTimers: vi.fn().mockResolvedValue(true),
}));

import { supportMessageHandler } from '../support.js';
import { sendToUser } from '../../../http/ws/connection-manager.js';

/**
 * Ответ сотрудника проекта A доходит в оба канала посетителя A — личку ботом
 * проекта A и виджет — и не доходит посетителю проекта B, у которого тот же
 * Telegram-номер и тот же номер темы.
 */

const TOPIC = 42;
const TG_USER = 700_000_001n;
const GROUP_A = -1_001_000_000_001;
const GROUP_B = -1_001_000_000_002;

function fakeApi() {
  return {
    sendMessage: vi.fn().mockResolvedValue({ message_id: 900, chat: { id: 1 }, date: 0 }),
    editMessageText: vi.fn().mockResolvedValue(true),
  };
}

describe('support reply isolation between projects', () => {
  let projectA: number;
  let projectB: number;
  let visitorA: User;
  let visitorB: User;
  let botA: ReturnType<typeof fakeApi>;
  let botB: ReturnType<typeof fakeApi>;

  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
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
    const visitor = { tgUserId: TG_USER, tgFirstName: 'Анна', topicId: TOPIC };
    visitorA = await testPrisma.user.create({
      data: {
        ...visitor,
        projectId: projectA,
        webSessionId: '550e8400-e29b-41d4-a716-4466554400a1',
      },
    });
    visitorB = await testPrisma.user.create({
      data: {
        ...visitor,
        projectId: projectB,
        webSessionId: '550e8400-e29b-41d4-a716-4466554400b1',
      },
    });

    botA = fakeApi();
    botB = fakeApi();
    registry.bots.clear();
    registry.bots.set(projectA, { api: botA });
    registry.bots.set(projectB, { api: botB });
  });

  function staffReply(projectId: number, groupId: number, text: string): BotContext {
    return {
      from: { id: 555, is_bot: false, first_name: 'Сотрудник' },
      message: {
        message_id: 300,
        message_thread_id: TOPIC,
        date: 0,
        chat: { id: groupId, type: 'supergroup', title: 'Поддержка' },
        text,
      },
      project: { projectId, connectionId: `connection-${String(projectId)}`, groupId },
      api: fakeApi(),
      reply: vi.fn().mockResolvedValue({}),
    } as unknown as BotContext;
  }

  it('should deliver the reply to both channels of the visitor of project A', async () => {
    await supportMessageHandler(staffReply(projectA, GROUP_A, 'Ответ для A'));

    expect(botA.sendMessage).toHaveBeenCalledWith(
      Number(TG_USER),
      'Ответ для A',
      expect.anything()
    );
    expect(sendToUser).toHaveBeenCalledWith(
      visitorA.id,
      'message',
      expect.objectContaining({ text: 'Ответ для A' })
    );
    const records = await testPrisma.messageMap.findMany();
    expect(records.map((r) => [r.userId, r.deliveryStatus])).toEqual([[visitorA.id, 'DELIVERED']]);
  });

  it('should not deliver the reply to the visitor of project B with the same Telegram id', async () => {
    await supportMessageHandler(staffReply(projectA, GROUP_A, 'Ответ для A'));

    expect(botB.sendMessage).not.toHaveBeenCalled();
    expect(sendToUser).not.toHaveBeenCalledWith(visitorB.id, expect.anything(), expect.anything());
    expect(await testPrisma.messageMap.count({ where: { userId: visitorB.id } })).toBe(0);
    expect((await testPrisma.user.findUnique({ where: { id: visitorB.id } }))?.status).toBe('NEW');
    expect((await testPrisma.user.findUnique({ where: { id: visitorA.id } }))?.status).toBe(
      'IN_PROGRESS'
    );
  });

  it('should deliver a reply in the same topic of project B to the visitor of project B only', async () => {
    await supportMessageHandler(staffReply(projectB, GROUP_B, 'Ответ для B'));

    expect(botB.sendMessage).toHaveBeenCalledWith(
      Number(TG_USER),
      'Ответ для B',
      expect.anything()
    );
    expect(botA.sendMessage).not.toHaveBeenCalled();
    expect(sendToUser).toHaveBeenCalledWith(visitorB.id, 'message', expect.anything());
    expect(sendToUser).not.toHaveBeenCalledWith(visitorA.id, expect.anything(), expect.anything());
    expect(await testPrisma.messageMap.count({ where: { userId: visitorA.id } })).toBe(0);
  });
});
