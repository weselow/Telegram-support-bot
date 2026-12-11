import type { BotContext } from '../context.js';
import { setConnectionStatus } from '../../services/connection-watch.service.js';

/** Личка посетителя и чужие группы не меняют состояние связи проекта. */
export async function myChatMemberHandler(ctx: BotContext): Promise<void> {
  const update = ctx.myChatMember;
  if (update?.chat.type !== 'supergroup' || update.chat.id !== ctx.project.groupId) return;
  const member = update.new_chat_member;
  const active =
    member.status === 'creator' ||
    (member.status === 'administrator' && member.can_manage_topics === true);
  await setConnectionStatus(
    ctx.project.projectId,
    active ? 'ACTIVE' : 'GROUP_LOST',
    'my_chat_member'
  );
}
