import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  testPrisma,
} from './test-client.js';
import { messageRepository } from '../repositories/message.repository.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { userRepository } from '../repositories/user.repository.js';

describe('message.repository', () => {
  let projectId: number;
  let userId: string;
  const now = new Date('2026-12-11T12:00:00Z');

  beforeAll(connectTestDatabase);
  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });
  beforeEach(async () => {
    await cleanDatabase();
    const account = await accountRepository.create({ name: 'Владелец' });
    projectId = (await projectRepository.create({ accountId: account.id, name: 'Поддержка' })).id;
    userId = (await userRepository.createWebUser({ projectId, webSessionId: 'visitor' })).id;
  });

  it('should resend only visitor messages failed after the break, in creation order', async () => {
    await testPrisma.messageMap.createMany({
      data: [
        {
          id: 'later',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'TELEGRAM',
          deliveryStatus: 'FAILED',
          createdAt: new Date('2026-12-11T11:00:00Z'),
        },
        {
          id: 'earlier',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: new Date('2026-12-11T10:00:01Z'),
        },
        {
          id: 'before-break',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: new Date('2026-12-11T09:59:59Z'),
        },
        {
          id: 'delivered',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'DELIVERED',
          createdAt: now,
        },
        {
          id: 'pending',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'PENDING',
          createdAt: now,
        },
      ],
    });
    expect(
      await messageRepository.findResendCandidates(projectId, new Date('2026-12-11T10:00:00Z'), now)
    ).toEqual([{ id: 'earlier' }, { id: 'later' }]);
  });

  it('should not resend support replies, internal notes or another project messages', async () => {
    const otherProject = await projectRepository.create({
      accountId: (await testPrisma.project.findUniqueOrThrow({ where: { id: projectId } }))
        .accountId,
      name: 'Другой',
    });
    const otherUser = await userRepository.createWebUser({
      projectId: otherProject.id,
      webSessionId: 'other',
    });
    await testPrisma.messageMap.createMany({
      data: [
        {
          userId,
          direction: 'SUPPORT_TO_USER',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: now,
        },
        {
          userId,
          direction: 'SUPPORT_TO_USER',
          channel: 'TELEGRAM',
          deliveryStatus: 'FAILED',
          isInternal: true,
          createdAt: now,
        },
        {
          userId: otherUser.id,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: now,
        },
      ],
    });
    expect(
      await messageRepository.findResendCandidates(projectId, new Date('2026-12-10'), now)
    ).toEqual([]);
  });

  it('should leave messages older than 24 hours failed and exclude them from resend', async () => {
    await testPrisma.messageMap.createMany({
      data: [
        {
          id: 'expired',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: new Date('2026-12-10T11:59:59Z'),
        },
        {
          id: 'boundary',
          userId,
          direction: 'USER_TO_SUPPORT',
          channel: 'WEB',
          deliveryStatus: 'FAILED',
          createdAt: new Date('2026-12-10T12:00:00Z'),
        },
      ],
    });
    expect(
      await messageRepository.findResendCandidates(projectId, new Date('2026-12-09'), now)
    ).toEqual([{ id: 'boundary' }]);
    expect(
      (await testPrisma.messageMap.findUniqueOrThrow({ where: { id: 'expired' } })).deliveryStatus
    ).toBe('FAILED');
  });
});
