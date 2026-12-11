import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  testPrisma,
} from './test-client.js';
import { DEFAULT_PROJECT_ID } from '../../constants/project.js';
import { webLinkTokenRepository } from '../repositories/web-link-token.repository.js';

describe('web-link-token.repository', () => {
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
    const user = await testPrisma.user.create({
      data: { projectId: DEFAULT_PROJECT_ID, webSessionId: 'link-token-session' },
    });
    userId = user.id;
  });

  it('should allow exactly one of two parallel attempts to consume a token', async () => {
    const token = await webLinkTokenRepository.create(userId);

    const results = await Promise.all([
      webLinkTokenRepository.consume(token.id),
      webLinkTokenRepository.consume(token.id),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((result) => !result)).toHaveLength(1);
    expect((await webLinkTokenRepository.findByToken(token.token))?.usedAt).toBeInstanceOf(Date);
  });

  it('should reject an already consumed token without changing its usage time', async () => {
    const token = await webLinkTokenRepository.create(userId);
    const usedAt = new Date('2026-12-01T10:00:00Z');
    await testPrisma.webLinkToken.update({ where: { id: token.id }, data: { usedAt } });

    expect(await webLinkTokenRepository.consume(token.id)).toBe(false);
    expect((await webLinkTokenRepository.findByToken(token.token))?.usedAt).toEqual(usedAt);
  });

  it('should reject an expired token without consuming it', async () => {
    const token = await webLinkTokenRepository.create(userId);
    await testPrisma.webLinkToken.update({
      where: { id: token.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect(await webLinkTokenRepository.consume(token.id)).toBe(false);
    expect((await webLinkTokenRepository.findByToken(token.token))?.usedAt).toBeNull();
  });
});
