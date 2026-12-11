import { describe, it, expect, beforeEach, vi } from 'vitest';
import { inspect } from 'node:util';
import { Api, Bot, BotError, Context, GrammyError, HttpError } from 'grammy';
import type { UserFromGetMe } from 'grammy/types';

vi.mock('../../config/env.js', () => ({
  env: { BOT_TOKEN: '1:token' },
}));

vi.mock('../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../handlers/start.js', () => ({ startHandler: vi.fn() }));
vi.mock('../handlers/message.js', () => ({ privateMessageHandler: vi.fn() }));
vi.mock('../handlers/support.js', () => ({ supportMessageHandler: vi.fn() }));
vi.mock('../handlers/callback.js', () => ({ callbackHandler: vi.fn() }));
vi.mock('../handlers/edit.js', () => ({
  privateEditHandler: vi.fn(),
  supportEditHandler: vi.fn(),
}));
vi.mock('../handlers/private-callback.js', () => ({ privateCallbackHandler: vi.fn() }));
vi.mock('../handlers/phone.js', () => ({ contactHandler: vi.fn() }));
vi.mock('../handlers/history.js', () => ({ historyHandler: vi.fn() }));
vi.mock('../handlers/connect.js', () => ({ connectHandler: vi.fn() }));
vi.mock('../handlers/my-chat-member.js', () => ({ myChatMemberHandler: vi.fn() }));

import { registerHandlers } from '../bot.js';
import { captureError } from '../../config/sentry.js';
import { logger } from '../../utils/logger.js';
import { privateMessageHandler } from '../handlers/message.js';
import { supportMessageHandler } from '../handlers/support.js';
import { callbackHandler } from '../handlers/callback.js';
import { supportEditHandler } from '../handlers/edit.js';
import { privateCallbackHandler } from '../handlers/private-callback.js';
import { connectHandler } from '../handlers/connect.js';
import { myChatMemberHandler } from '../handlers/my-chat-member.js';
import type { BotContext } from '../context.js';

const TOKEN = '777777777:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const OWNER = {
  projectId: 7,
  connectionId: '77777777-7777-4777-8777-777777777777',
  groupId: -1007000000007,
};
const OTHER_PROJECT_GROUP_ID = -1008000000008;
/** Чей бот — так он назван в записях об ошибках */
const OWNER_IDS = { projectId: OWNER.projectId, connectionId: OWNER.connectionId };

const ME: UserFromGetMe = {
  id: 777777777,
  is_bot: true,
  first_name: 'Bot',
  username: 'bot_7',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

const VISITOR = { id: 555, is_bot: false, first_name: 'Посетитель' };
const STAFF = { id: 444, is_bot: false, first_name: 'Сотрудник' };

function groupChat(id: number) {
  return { id, type: 'supergroup' as const, title: 'Поддержка', is_forum: true as const };
}

function privateMessage() {
  return {
    update_id: 801,
    message: {
      message_id: 1,
      date: 1765350000,
      chat: { id: VISITOR.id, type: 'private' as const, first_name: VISITOR.first_name },
      from: VISITOR,
      text: 'привет',
    },
  };
}

function groupMessage(groupId: number) {
  return {
    update_id: 802,
    message: {
      message_id: 2,
      date: 1765350000,
      chat: groupChat(groupId),
      from: STAFF,
      message_thread_id: 12,
      is_topic_message: true,
      text: 'ответ сотрудника',
    },
  };
}

function connectMessage(groupId: number) {
  return { update_id: 899, message: {
    message_id: 20, date: 1765350000, chat: groupChat(groupId), from: STAFF,
    text: '/connect ABCDEFGH', entities: [{ offset: 0, length: 8, type: 'bot_command' as const }],
  } };
}

function groupEdit(groupId: number) {
  const { message } = groupMessage(groupId);
  return { update_id: 803, edited_message: { ...message, edit_date: 1765350100 } };
}

function groupCallback(groupId: number) {
  return {
    update_id: 804,
    callback_query: {
      id: 'cb-1',
      from: STAFF,
      chat_instance: 'ci-1',
      data: 'status:CLOSED:user-1',
      message: { message_id: 3, date: 1765350000, chat: groupChat(groupId), text: 'карточка' },
    },
  };
}

function privateCallback() {
  return {
    update_id: 805,
    callback_query: {
      id: 'cb-2',
      from: VISITOR,
      chat_instance: 'ci-2',
      data: 'resolve:user-1',
      message: {
        message_id: 4,
        date: 1765350000,
        chat: { id: VISITOR.id, type: 'private' as const, first_name: VISITOR.first_name },
        text: 'решено?',
      },
    },
  };
}

/** Проект, с которым обработчик получил обновление */
function projectOf(handler: unknown): unknown {
  const call = vi.mocked(handler as (ctx: BotContext) => unknown).mock.calls[0];
  return call?.[0].project;
}

function failedUpdate(instance: Bot<BotContext>, error: unknown): BotError<BotContext> {
  const update = {
    update_id: 701,
    message: {
      message_id: 1,
      date: 1765350000,
      chat: { id: 555, type: 'private' as const, first_name: 'Посетитель' },
      text: 'привет',
    },
  };
  return new BotError(error, new Context(update, instance.api, ME));
}

describe('bot', () => {
  describe('registerHandlers: project of the update', () => {
    function botOf(project: typeof OWNER | (Omit<typeof OWNER, 'groupId'> & { groupId: null })) {
      const instance = new Bot<BotContext>(TOKEN, { botInfo: ME });
      registerHandlers(instance, project);
      return instance;
    }

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('should hand a private message to the private handler with the bot project', async () => {
      await botOf(OWNER).handleUpdate(privateMessage());

      expect(privateMessageHandler).toHaveBeenCalledTimes(1);
      expect(projectOf(privateMessageHandler)).toEqual(OWNER);
      expect(supportMessageHandler).not.toHaveBeenCalled();
    });

    it('should hand a private callback to the private handler with the bot project', async () => {
      await botOf(OWNER).handleUpdate(privateCallback());

      expect(projectOf(privateCallbackHandler)).toEqual(OWNER);
      expect(callbackHandler).not.toHaveBeenCalled();
    });

    it('should treat the project group as the support group', async () => {
      const instance = botOf(OWNER);

      await instance.handleUpdate(groupMessage(OWNER.groupId));
      await instance.handleUpdate(groupEdit(OWNER.groupId));
      await instance.handleUpdate(groupCallback(OWNER.groupId));

      expect(projectOf(supportMessageHandler)).toEqual(OWNER);
      expect(projectOf(supportEditHandler)).toEqual(OWNER);
      expect(projectOf(callbackHandler)).toEqual(OWNER);
      expect(privateMessageHandler).not.toHaveBeenCalled();
    });

    it('should pass /connect from an unlinked group before rejecting foreign groups', async () => {
      await botOf(OWNER).handleUpdate(connectMessage(OTHER_PROJECT_GROUP_ID));
      expect(connectHandler).toHaveBeenCalledTimes(1);
      expect(supportMessageHandler).not.toHaveBeenCalled();
    });

    it('should not treat a group of another project as the support group of this bot', async () => {
      const instance = botOf(OWNER);

      await instance.handleUpdate(groupMessage(OTHER_PROJECT_GROUP_ID));
      await instance.handleUpdate(groupEdit(OTHER_PROJECT_GROUP_ID));
      await instance.handleUpdate(groupCallback(OTHER_PROJECT_GROUP_ID));

      expect(supportMessageHandler).not.toHaveBeenCalled();
      expect(supportEditHandler).not.toHaveBeenCalled();
      expect(callbackHandler).not.toHaveBeenCalled();
      expect(privateMessageHandler).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: OWNER.projectId, chatId: OTHER_PROJECT_GROUP_ID }),
        'Update from a group other than the project support group ignored'
      );
    });

    it('should ignore group updates when the project has no support group', async () => {
      const instance = botOf({ ...OWNER, groupId: null });

      await instance.handleUpdate(groupMessage(OWNER.groupId));
      await instance.handleUpdate(groupCallback(OWNER.groupId));

      expect(supportMessageHandler).not.toHaveBeenCalled();
      expect(callbackHandler).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: OWNER.projectId, groupId: null }),
        'Update from a group other than the project support group ignored'
      );
    });

    it('should still serve private chats when the project has no support group', async () => {
      await botOf({ ...OWNER, groupId: null }).handleUpdate(privateMessage());

      expect(privateMessageHandler).toHaveBeenCalledTimes(1);
    });
  });

  describe('registerHandlers', () => {
    let instance: Bot<BotContext>;

    beforeEach(() => {
      vi.clearAllMocks();
      instance = new Bot<BotContext>(TOKEN, { botInfo: ME });
      registerHandlers(instance, OWNER);
    });

    it('should route membership updates through the project handler', async () => {
      await instance.handleUpdate({ update_id: 901, my_chat_member: {
        chat: groupChat(OWNER.groupId), from: STAFF, date: 1765350000,
        old_chat_member: { status: 'member', user: ME },
        new_chat_member: { status: 'left', user: ME },
      } });
      expect(myChatMemberHandler).toHaveBeenCalledTimes(1);
      expect(vi.mocked(myChatMemberHandler).mock.calls[0]?.[0].project).toEqual(OWNER);
    });

    it.each([
      [
        'grammyError',
        new GrammyError(
          "Call to 'sendMessage' failed!",
          { ok: false, error_code: 400, description: 'Bad Request: chat not found' },
          'sendMessage',
          {}
        ),
      ],
      ['httpError', new HttpError("Network request for 'sendMessage' failed!", new Error('reset'))],
      ['unknownError', new Error('handler failed')],
    ])('should name the bot owner when reporting a %s', async (action, error) => {
      await instance.errorHandler(failedUpdate(instance, error));

      expect(logger.error).toHaveBeenCalledWith(
        { ...OWNER_IDS, updateId: 701 },
        'Error while handling update'
      );
      expect(captureError).toHaveBeenCalledWith(
        error,
        expect.objectContaining({ ...OWNER_IDS, updateId: 701, action })
      );
    });

    it('should not log the bot token', async () => {
      await instance.errorHandler(failedUpdate(instance, new Error('handler failed')));

      expect(inspect(vi.mocked(logger.error).mock.calls, { depth: 20 })).not.toContain(TOKEN);
      expect(instance.api).toBeInstanceOf(Api);
    });
  });
});
