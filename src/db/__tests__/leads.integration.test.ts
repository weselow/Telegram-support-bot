import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  testPrisma,
  connectTestDatabase,
  disconnectTestDatabase,
  cleanDatabase,
} from './test-client.js';
import { accountRepository } from '../repositories/account.repository.js';
import { projectRepository } from '../repositories/project.repository.js';
import { userRepository, type LeadFilter } from '../repositories/user.repository.js';

const ALL: LeadFilter = { search: '', state: 'all' };
const FIRST_PAGE = { skip: 0, take: 50 };

describe('user.repository leads', () => {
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

  async function webVisitor(data: { projectId?: number; phone?: string; session: string }) {
    const user = await userRepository.createWebUser({
      projectId: data.projectId ?? projectId,
      webSessionId: data.session,
    });
    return data.phone ? userRepository.updatePhone(user.id, data.phone) : user;
  }

  async function names(filter: LeadFilter): Promise<(string | null)[]> {
    const { rows } = await userRepository.findLeadPage(projectId, filter, FIRST_PAGE);
    return rows.map((row) => row.phone ?? row.tgUsername);
  }

  it('should list visitors with a phone or Telegram and leave out a visitor without contacts', async () => {
    await webVisitor({ session: 's-1', phone: '+79170000017' });
    await webVisitor({ session: 's-2' });
    await userRepository.create({
      projectId,
      tgUserId: 9001n,
      tgUsername: 'dasha_design',
      tgFirstName: 'Даша',
      topicId: 5,
    });

    const page = await userRepository.findLeadPage(projectId, ALL, FIRST_PAGE);

    expect(page.total).toBe(2);
    expect(page.rows.map((row) => row.phone ?? row.tgUsername).sort()).toEqual([
      '+79170000017',
      'dasha_design',
    ]);
  });

  it('should not list leads of another project', async () => {
    await webVisitor({ projectId: otherProjectId, session: 's-x', phone: '+79990000000' });

    const page = await userRepository.findLeadPage(projectId, ALL, FIRST_PAGE);
    const exported = await userRepository.findLeadsForExport(projectId, ALL, 100);

    expect(page).toEqual({ rows: [], total: 0 });
    expect(exported).toEqual([]);
  });

  it('should filter new and handled leads and search by name, username and phone digits', async () => {
    const anna = await webVisitor({ session: 's-1', phone: '+7 917 000-00-42' });
    await userRepository.create({
      projectId,
      tgUserId: 9002n,
      tgUsername: 'sergey_k',
      tgFirstName: 'Сергей',
      topicId: 6,
    });
    await userRepository.setLeadHandled(projectId, anna.id, new Date());

    expect(await names({ search: '', state: 'new' })).toEqual(['sergey_k']);
    expect(await names({ search: '', state: 'handled' })).toEqual(['+7 917 000-00-42']);
    expect(await names({ search: 'серг', state: 'all' })).toEqual(['sergey_k']);
    expect(await names({ search: 'SERGEY', state: 'all' })).toEqual(['sergey_k']);
    expect(await names({ search: '000-00-42', state: 'all' })).toEqual(['+7 917 000-00-42']);
    expect(await names({ search: 'Николай', state: 'all' })).toEqual([]);
  });

  it('should give the first message of the visitor, not a note or a reply', async () => {
    const lead = await webVisitor({ session: 's-1', phone: '+79170000017' });
    const base = { userId: lead.id, channel: 'WEB' as const };
    await testPrisma.messageMap.create({
      data: { ...base, direction: 'SUPPORT_TO_USER', text: 'Здравствуйте', createdAt: new Date(1000) },
    });
    await testPrisma.messageMap.create({
      data: { ...base, direction: 'USER_TO_SUPPORT', text: 'Нужна кухня', createdAt: new Date(2000) },
    });
    await testPrisma.messageMap.create({
      data: { ...base, direction: 'USER_TO_SUPPORT', text: 'И стол', createdAt: new Date(3000) },
    });

    const { rows } = await userRepository.findLeadPage(projectId, ALL, FIRST_PAGE);

    expect(rows[0]?.messages).toEqual([{ text: 'Нужна кухня' }]);
  });

  it('should mark and unmark a lead only in its own project', async () => {
    const lead = await webVisitor({ session: 's-1', phone: '+79170000017' });
    const silent = await webVisitor({ session: 's-2' });

    expect(await userRepository.setLeadHandled(otherProjectId, lead.id, new Date())).toBe(false);
    expect(await userRepository.setLeadHandled(projectId, silent.id, new Date())).toBe(false);
    expect((await userRepository.findById(lead.id))?.leadHandledAt).toBeNull();

    expect(await userRepository.setLeadHandled(projectId, lead.id, new Date())).toBe(true);
    expect((await userRepository.findById(lead.id))?.leadHandledAt).toBeInstanceOf(Date);
    expect(await userRepository.setLeadHandled(projectId, lead.id, null)).toBe(true);
    expect((await userRepository.findById(lead.id))?.leadHandledAt).toBeNull();
  });

  it('should page leads with the newest contact first', async () => {
    const first = await webVisitor({ session: 's-1', phone: '+79170000001' });
    const second = await webVisitor({ session: 's-2', phone: '+79170000002' });
    await testPrisma.user.update({
      where: { id: first.id },
      data: { contactReceivedAt: new Date('2026-12-01T00:00:00Z') },
    });
    await testPrisma.user.update({
      where: { id: second.id },
      data: { contactReceivedAt: new Date('2026-12-02T00:00:00Z') },
    });

    const page = await userRepository.findLeadPage(projectId, ALL, { skip: 1, take: 1 });

    expect(page.total).toBe(2);
    expect(page.rows.map((row) => row.id)).toEqual([first.id]);
  });
});
