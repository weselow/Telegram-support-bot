import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../__tests__/test-client.js';
import { accountRepository } from '../account.repository.js';
import { projectRepository } from '../project.repository.js';
import { telegramConnectionRepository } from '../telegram-connection.repository.js';

describe('telegram-connection.repository', () => {
  beforeAll(connectTestDatabase);
  beforeEach(cleanDatabase);
  afterAll(async () => {
    await cleanDatabase();
    await disconnectTestDatabase();
  });

  it('should allow only one concurrent transition and never recover a revoked token', async () => {
    const account = await accountRepository.create({ tgUserId: 100n });
    const project = await projectRepository.create({ accountId: account.id, name: 'Поддержка' });
    const original = await telegramConnectionRepository.create({
      projectId: project.id,
      botId: 77n,
      botUsername: 'test_support_bot',
      botToken: '77:synthetic-integration-token',
      groupId: -1007n,
    });
    const changes = await Promise.all([
      telegramConnectionRepository.changeStatus(project.id, 'GROUP_LOST'),
      telegramConnectionRepository.changeStatus(project.id, 'GROUP_LOST'),
    ]);
    expect(changes.sort()).toEqual([false, true]);
    const lost = await telegramConnectionRepository.findByProjectId(project.id);
    expect(lost?.status).toBe('GROUP_LOST');
    expect(lost?.statusChangedAt).toBeInstanceOf(Date);
    expect(lost?.groupId).toBe(original.groupId);
    expect(await telegramConnectionRepository.changeStatus(project.id, 'GROUP_LOST')).toBe(false);
    expect(
      (await telegramConnectionRepository.findByProjectId(project.id))?.statusChangedAt
    ).toEqual(lost?.statusChangedAt);
    expect(await telegramConnectionRepository.changeStatus(project.id, 'ACTIVE')).toBe(true);
    expect(await telegramConnectionRepository.changeStatus(project.id, 'TOKEN_REVOKED')).toBe(true);
    expect(await telegramConnectionRepository.changeStatus(project.id, 'ACTIVE')).toBe(false);
    expect(await telegramConnectionRepository.changeStatus(project.id, 'GROUP_LOST')).toBe(false);
    expect((await telegramConnectionRepository.findByProjectId(project.id))?.status).toBe(
      'TOKEN_REVOKED'
    );
  });
});
