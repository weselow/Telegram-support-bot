import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Job } from 'bullmq';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from '../../db/__tests__/test-client.js';
import type { User } from '../../generated/prisma/client.js';

type Processor = (job: Job) => Promise<void>;

interface FakeApi {
  sendMessage: ReturnType<typeof vi.fn>;
  getChatAdministrators: ReturnType<typeof vi.fn>;
}

const registry = vi.hoisted(() => ({
  processors: new Map<string, (job: unknown) => Promise<void>>(),
  desks: new Map<number, { api: unknown; projectId: number; groupId: number }>(),
  bots: new Map<number, { api: unknown }>(),
}));

// Рабочий процесс BullMQ не нужен: проверяется обработчик задачи на настоящей базе
vi.mock('bullmq', () => ({
  Worker: class {
    constructor(name: string, processor: (job: unknown) => Promise<void>) {
      registry.processors.set(name, processor);
    }
    on(): this {
      return this;
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

vi.mock('../../config/redis.js', () => ({ getRedisConnection: () => ({}) }));

vi.mock('../../bot/bot-registry.js', () => ({
  getSupportDesk: (projectId: number) => registry.desks.get(projectId) ?? null,
  getProjectBot: (projectId: number) => registry.bots.get(projectId) ?? null,
}));

import { startSlaWorker, stopSlaWorker } from '../sla.worker.js';
import { startAutocloseWorker, stopAutocloseWorker } from '../autoclose.worker.js';

/**
 * Изоляция проектов в фоновых задачах. У проектов A и B одна и та же тема №42 и
 * один Telegram-номер посетителя. Задача по обращению проекта A пишет только в
 * группу и бот проекта A и меняет только обращение проекта A.
 */

const TOPIC = 42;
const TG_USER = 700_000_001n;
const GROUP_A = -1_001_000_000_001;
const GROUP_B = -1_001_000_000_002;

function fakeApi(): FakeApi {
  return {
    sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
    getChatAdministrators: vi
      .fn()
      .mockResolvedValue([
        { status: 'creator', user: { id: 555, is_bot: false, first_name: 'Админ' } },
      ]),
  };
}

function job(data: object): Job {
  return { id: 'job-1', data } as unknown as Job;
}

function processor(name: string): Processor {
  const found = registry.processors.get(name);
  if (!found) {
    throw new Error(`Worker ${name} is not started`);
  }
  return found as Processor;
}

describe('project isolation in background jobs', () => {
  let visitorA: User;
  let visitorB: User;
  let deskA: FakeApi;
  let deskB: FakeApi;
  let botA: FakeApi;
  let botB: FakeApi;

  beforeAll(async () => {
    await connectTestDatabase();
    startSlaWorker();
    startAutocloseWorker();
  });

  afterAll(async () => {
    await stopSlaWorker();
    await stopAutocloseWorker();
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    const account = await testPrisma.account.create({ data: { name: 'Владелец' } });
    const projectA = await testPrisma.project.create({
      data: { accountId: account.id, name: 'A', publicKey: 'pk_' + 'a'.repeat(32) },
    });
    const projectB = await testPrisma.project.create({
      data: { accountId: account.id, name: 'B', publicKey: 'pk_' + 'b'.repeat(32) },
    });
    const visitor = { tgUserId: TG_USER, tgFirstName: 'Анна', topicId: TOPIC };
    visitorA = await testPrisma.user.create({ data: { ...visitor, projectId: projectA.id } });
    visitorB = await testPrisma.user.create({ data: { ...visitor, projectId: projectB.id } });

    deskA = fakeApi();
    deskB = fakeApi();
    botA = fakeApi();
    botB = fakeApi();
    registry.desks.clear();
    registry.desks.set(projectA.id, { api: deskA, projectId: projectA.id, groupId: GROUP_A });
    registry.desks.set(projectB.id, { api: deskB, projectId: projectB.id, groupId: GROUP_B });
    registry.bots.clear();
    registry.bots.set(projectA.id, { api: botA });
    registry.bots.set(projectB.id, { api: botB });
  });

  describe('sla', () => {
    it('should remind in the group of the ticket project only', async () => {
      await processor('sla')(
        job({ userId: visitorA.id, topicId: TOPIC, level: 'first', minutes: 10 })
      );

      expect(deskA.sendMessage).toHaveBeenCalledWith(
        GROUP_A,
        expect.any(String),
        expect.objectContaining({ message_thread_id: TOPIC })
      );
      expect(deskB.sendMessage).not.toHaveBeenCalled();
      expect(deskB.getChatAdministrators).not.toHaveBeenCalled();
    });

    it('should escalate to the admins of the ticket project only', async () => {
      await processor('sla')(
        job({ userId: visitorB.id, topicId: TOPIC, level: 'escalation', minutes: 120 })
      );

      expect(deskB.sendMessage).toHaveBeenCalledWith(
        GROUP_B,
        expect.any(String),
        expect.anything()
      );
      expect(deskB.sendMessage).toHaveBeenCalledWith(555, expect.any(String), expect.anything());
      expect(deskA.sendMessage).not.toHaveBeenCalled();
      expect(deskA.getChatAdministrators).not.toHaveBeenCalled();
    });
  });

  describe('autoclose', () => {
    beforeEach(async () => {
      await testPrisma.user.updateMany({ data: { status: 'WAITING_CLIENT' } });
    });

    it('should close the ticket of project A and leave the same topic of project B', async () => {
      await processor('autoclose')(job({ userId: visitorA.id, topicId: TOPIC, days: 3 }));

      expect((await testPrisma.user.findUnique({ where: { id: visitorA.id } }))?.status).toBe(
        'CLOSED'
      );
      expect((await testPrisma.user.findUnique({ where: { id: visitorB.id } }))?.status).toBe(
        'WAITING_CLIENT'
      );
      expect(await testPrisma.ticketEvent.count({ where: { userId: visitorB.id } })).toBe(0);
      expect(await testPrisma.ticketEvent.count({ where: { userId: visitorA.id } })).toBe(1);
    });

    it('should tell the visitor and the group of project A only', async () => {
      await processor('autoclose')(job({ userId: visitorA.id, topicId: TOPIC, days: 3 }));

      expect(botA.sendMessage).toHaveBeenCalledWith(Number(TG_USER), expect.any(String));
      expect(deskA.sendMessage).toHaveBeenCalledWith(
        GROUP_A,
        expect.any(String),
        expect.objectContaining({ message_thread_id: TOPIC })
      );
      expect(botB.sendMessage).not.toHaveBeenCalled();
      expect(deskB.sendMessage).not.toHaveBeenCalled();
    });

    it('should close and tell project B only when the job is for project B', async () => {
      await processor('autoclose')(job({ userId: visitorB.id, topicId: TOPIC, days: 3 }));

      expect((await testPrisma.user.findUnique({ where: { id: visitorB.id } }))?.status).toBe(
        'CLOSED'
      );
      expect((await testPrisma.user.findUnique({ where: { id: visitorA.id } }))?.status).toBe(
        'WAITING_CLIENT'
      );
      expect(await testPrisma.ticketEvent.count({ where: { userId: visitorA.id } })).toBe(0);
      expect(botB.sendMessage).toHaveBeenCalledWith(Number(TG_USER), expect.any(String));
      expect(deskB.sendMessage).toHaveBeenCalledWith(
        GROUP_B,
        expect.any(String),
        expect.objectContaining({ message_thread_id: TOPIC })
      );
      expect(botA.sendMessage).not.toHaveBeenCalled();
      expect(deskA.sendMessage).not.toHaveBeenCalled();
    });
  });
});
