import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { userRepository, type TicketFilter } from '../repositories/user.repository.js';
import { messageRepository } from '../repositories/message.repository.js';

const ALL: TicketFilter = { search: '', status: 'all', undeliveredOnly: false };
const FIRST_PAGE = { skip: 0, take: 20 };

describe('tickets repositories', () => {
  let projectId: number;
  let otherProjectId: number;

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
    const other = await accountRepository.create({ name: 'Чужой' });
    otherProjectId = (await projectRepository.create({ accountId: other.id, name: 'Чужой' })).id;
  });

  async function visitor(session: string, inProject = projectId, createdAt?: Date) {
    const user = await userRepository.createWebUser({ projectId: inProject, webSessionId: session });
    return createdAt
      ? testPrisma.user.update({ where: { id: user.id }, data: { createdAt } })
      : user;
  }

  function say(
    userId: string,
    text: string,
    extra: Partial<{
      deliveryStatus: 'DELIVERED' | 'PENDING' | 'FAILED';
      isInternal: boolean;
      createdAt: Date;
    }> = {}
  ) {
    return testPrisma.messageMap.create({
      data: { userId, direction: 'USER_TO_SUPPORT', channel: 'WEB', text, ...extra },
    });
  }

  it('should return only tickets of the project', async () => {
    await visitor('s-1');
    await visitor('s-x', otherProjectId);

    const page = await userRepository.findTicketPage(projectId, ALL, FIRST_PAGE);

    expect(page.total).toBe(1);
    expect(page.rows.map((row) => row.webSessionId)).toEqual(['s-1']);
  });

  it('should sort the list newest first', async () => {
    await visitor('old', projectId, new Date('2026-12-01T10:00:00Z'));
    await visitor('new', projectId, new Date('2026-12-05T10:00:00Z'));
    await visitor('mid', projectId, new Date('2026-12-03T10:00:00Z'));

    const page = await userRepository.findTicketPage(projectId, ALL, FIRST_PAGE);

    expect(page.rows.map((row) => row.webSessionId)).toEqual(['new', 'mid', 'old']);
  });

  it('should filter undelivered tickets', async () => {
    const bad = await visitor('bad');
    const good = await visitor('good');
    await say(bad.id, 'не дошло', { deliveryStatus: 'FAILED' });
    await say(good.id, 'дошло', { deliveryStatus: 'DELIVERED' });

    const page = await userRepository.findTicketPage(
      projectId,
      { ...ALL, undeliveredOnly: true },
      FIRST_PAGE
    );

    expect(page.rows.map((row) => row.webSessionId)).toEqual(['bad']);
    expect(await messageRepository.countFailedInProject(projectId)).toBe(1);
    expect(await messageRepository.countFailedInProject(otherProjectId)).toBe(0);
    const counts = await messageRepository.countUndeliveredByUsers([bad.id, good.id]);
    expect(counts.get(bad.id)).toEqual({ failed: 1, pending: 0 });
    expect(counts.has(good.id)).toBe(false);
  });

  it('should filter by status and search by message words, counting no internal notes', async () => {
    const closed = await visitor('closed');
    await testPrisma.user.update({ where: { id: closed.id }, data: { status: 'CLOSED' } });
    const open = await visitor('open');
    await say(closed.id, 'нужен угловой стол');
    await say(open.id, 'привет');
    await say(open.id, 'секретная заметка про стол', { isInternal: true });

    const byStatus = await userRepository.findTicketPage(projectId, { ...ALL, status: 'CLOSED' }, FIRST_PAGE);
    const byWords = await userRepository.findTicketPage(projectId, { ...ALL, search: 'угловой' }, FIRST_PAGE);
    const byNote = await userRepository.findTicketPage(projectId, { ...ALL, search: 'секретная' }, FIRST_PAGE);
    const all = await userRepository.findTicketPage(projectId, ALL, FIRST_PAGE);

    expect(byStatus.rows.map((row) => row.webSessionId)).toEqual(['closed']);
    expect(byWords.rows.map((row) => row.webSessionId)).toEqual(['closed']);
    expect(byNote.total).toBe(0);
    expect(all.rows.find((row) => row.webSessionId === 'open')?._count.messages).toBe(1);
  });

  it('should not find a ticket of another project by its id', async () => {
    const foreign = await visitor('s-x', otherProjectId);
    const own = await visitor('s-1');

    expect(await userRepository.findTicketInProject(projectId, foreign.id)).toBeNull();
    expect((await userRepository.findTicketInProject(projectId, own.id))?.id).toBe(own.id);
  });

  it('should show internal notes only in the owner history', async () => {
    const user = await visitor('s-1');
    await say(user.id, 'вопрос', { createdAt: new Date('2026-12-10T10:00:00Z') });
    await say(user.id, '// заметка', { isInternal: true, createdAt: new Date('2026-12-10T10:01:00Z') });
    await say(user.id, 'не дошло', { deliveryStatus: 'FAILED', createdAt: new Date('2026-12-10T10:02:00Z') });

    const owner = await messageRepository.findAdminHistory(user.id, 500);
    const forVisitor = await messageRepository.getHistory(user.id);

    expect(owner.map((m) => m.text)).toEqual(['вопрос', '// заметка', 'не дошло']);
    expect(forVisitor.map((m) => m.text)).toEqual(['вопрос']);
  });

  it('should keep the last records when the history is longer than the limit', async () => {
    const user = await visitor('s-1');
    await say(user.id, 'раз', { createdAt: new Date('2026-12-10T10:00:00Z') });
    await say(user.id, 'два', { createdAt: new Date('2026-12-10T10:01:00Z') });
    await say(user.id, 'три', { createdAt: new Date('2026-12-10T10:02:00Z') });

    const owner = await messageRepository.findAdminHistory(user.id, 2);

    expect(owner.map((m) => m.text)).toEqual(['два', 'три']);
  });
});
