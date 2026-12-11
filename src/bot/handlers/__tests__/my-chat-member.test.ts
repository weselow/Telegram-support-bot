import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotContext } from '../../context.js';
import { myChatMemberHandler } from '../my-chat-member.js';
import { setConnectionStatus } from '../../../services/connection-watch.service.js';

vi.mock('../../../services/connection-watch.service.js', () => ({ setConnectionStatus: vi.fn() }));

describe('my-chat-member', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [{ status: 'kicked' }, 'GROUP_LOST'],
    [{ status: 'left' }, 'GROUP_LOST'],
    [{ status: 'member' }, 'GROUP_LOST'],
    [{ status: 'administrator', can_manage_topics: false }, 'GROUP_LOST'],
    [{ status: 'administrator', can_manage_topics: true }, 'ACTIVE'],
    [{ status: 'creator' }, 'ACTIVE'],
  ] as const)('should set %s to %s for the project group', async (member, status) => {
    const ctx = {
      project: { projectId: 7, groupId: -1007 },
      myChatMember: {
        chat: { id: -1007, type: 'supergroup' },
        new_chat_member: member,
      },
    } as unknown as BotContext;
    await myChatMemberHandler(ctx);
    expect(setConnectionStatus).toHaveBeenCalledWith(7, status, 'my_chat_member');
  });

  it.each([
    [-1008, 'supergroup'],
    [100, 'private'],
    [-1007, 'group'],
  ] as const)('should ignore a foreign or private chat: %s/%s', async (id, type) => {
    const ctx = {
      project: { projectId: 7, groupId: -1007 },
      myChatMember: {
        chat: { id, type },
        new_chat_member: { status: 'kicked' },
      },
    } as unknown as BotContext;
    await myChatMemberHandler(ctx);
    expect(setConnectionStatus).not.toHaveBeenCalled();
  });
});
