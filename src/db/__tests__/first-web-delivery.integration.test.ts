import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { messageRepository } from '../repositories/message.repository.js';

type Status = 'DELIVERED' | 'PENDING' | 'FAILED';

describe('message.repository findFirstWebVisitorDelivery', () => {
  let projectId: number;
  let otherProjectId: number;
  let userId: string;

  beforeAll(async () => {
    await connectTestDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    const account = await accountRepository.create({ name: 'Владелец' });
    projectId = (await projectRepository.create({ accountId: account.id, name: 'Мебель' })).id;
    otherProjectId = (await projectRepository.create({ accountId: account.id, name: 'Чужой' })).id;
    userId = (await userRepository.createWebUser({ projectId, webSessionId: 's-1' })).id;
  });

  function say(
    status: Status,
    minute: number,
    extra: Partial<{
      userId: string;
      direction: 'USER_TO_SUPPORT' | 'SUPPORT_TO_USER';
      channel: 'WEB' | 'TELEGRAM';
      deliveryError: string;
    }> = {}
  ) {
    return testPrisma.messageMap.create({
      data: {
        userId,
        direction: 'USER_TO_SUPPORT',
        channel: 'WEB',
        text: 'Проверка',
        deliveryStatus: status,
        createdAt: new Date(Date.UTC(2026, 11, 11, 10, minute)),
        ...extra,
      },
    });
  }

  it('should give the delivered message even when a failed one came first', async () => {
    await say('FAILED', 1, { deliveryError: 'TOPIC: no_support_desk' });
    await say('DELIVERED', 2);

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toEqual({
      deliveryStatus: 'DELIVERED',
      deliveryError: null,
    });
  });

  it('should give the reason of the last failed message when none was delivered', async () => {
    await say('FAILED', 1, { deliveryError: 'old reason' });
    await say('FAILED', 2, { deliveryError: 'last reason' });

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toEqual({
      deliveryStatus: 'FAILED',
      deliveryError: 'last reason',
    });
  });

  it('should give null for a pending message', async () => {
    await say('PENDING', 1);

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toBeNull();
  });

  it('should give null when only staff replies exist', async () => {
    await say('DELIVERED', 1, { direction: 'SUPPORT_TO_USER' });

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toBeNull();
  });

  it('should not count a message from a private chat', async () => {
    await say('DELIVERED', 1, { channel: 'TELEGRAM' });

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toBeNull();
  });

  it('should not count a message of another project', async () => {
    const stranger = await userRepository.createWebUser({
      projectId: otherProjectId,
      webSessionId: 's-x',
    });
    await say('DELIVERED', 1, { userId: stranger.id });

    expect(await messageRepository.findFirstWebVisitorDelivery(projectId)).toBeNull();
  });
});
