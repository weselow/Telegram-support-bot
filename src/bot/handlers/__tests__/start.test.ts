import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { BotContext, ProjectScope } from '../../context.js';
import type { Project, User } from '../../../generated/prisma/client.js';
import { startHandler } from '../start.js';
import { visitorChannels } from '../../../channels/index.js';
import { messages } from '../../../config/messages.js';

const LINK_TOKEN = 'link_0123456789abcdef0123456789abcdef';

// Mock dependencies
vi.mock('../../../services/onboarding.service.js', () => ({
  setOnboardingState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../http/routes/ask-support.js', () => ({
  getRedirectData: vi.fn().mockResolvedValue({ status: 'notFound' }),
}));

vi.mock('../../../services/web-chat.service.js', () => ({
  processLinkToken: vi.fn(),
}));

// Тексты посетителя читает настоящий visitor-texts.service: подменена только база
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../../http/ws/connection-manager.js', () => ({
  sendToUser: vi.fn(),
}));

vi.mock('../../bot-registry.js', () => ({
  getProjectBot: vi.fn(() => ({ api: { sendMessage: vi.fn() } })),
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

/** Проект бота, принявшего обновление */
const PROJECT = { projectId: 7, connectionId: 'connection-1', groupId: -1001234567890 };

/** Проект бота без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT_ROW: Project = {
  id: 7,
  accountId: 3,
  name: 'Dellshop.ru',
  publicKey: 'pk_00000000000000000000000000000007',
  timezone: null,
  allowAnyOrigin: false,
  slaFirstReminderMinutes: null,
  slaSecondReminderMinutes: null,
  slaEscalationMinutes: null,
  autocloseDays: null,
  escalationTgUserId: null,
  widgetSettings: null,
  texts: null,
  wizardSteps: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};

/** Приветствие из config/messages.json с названием проекта на месте {site} */
function defaultWelcome(site: string): string {
  return messages.welcome.replace('{site}', site);
}

type MockContext = {
  project: ProjectScope;
  reply: Mock;
  match?: string;
  from?: {
    id: number;
    first_name: string;
    is_bot: boolean;
  };
};

describe('startHandler', () => {
  let mockCtx: MockContext;
  let findProject: Mock;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCtx = {
      project: PROJECT,
      reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
      from: {
        id: 123456,
        first_name: 'TestUser',
        is_bot: false,
      },
    };
    const projectRepo = await import('../../../db/repositories/project.repository.js');
    findProject = projectRepo.projectRepository.findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);
  });

  it('should send welcome message', async () => {
    await startHandler(mockCtx as unknown as BotContext);

    expect(mockCtx.reply).toHaveBeenCalledTimes(1);
    expect(mockCtx.reply).toHaveBeenCalledWith(
      expect.stringContaining('Здравствуйте')
    );
  });

  it('should name the project of the bot in the default welcome', async () => {
    await startHandler(mockCtx as unknown as BotContext);

    expect(mockCtx.reply).toHaveBeenCalledWith(defaultWelcome('Dellshop.ru'));
    expect(findProject).toHaveBeenCalledWith(PROJECT.projectId);
  });

  it('should greet with the welcome text of the project of the bot', async () => {
    findProject.mockResolvedValue({
      ...PROJECT_ROW,
      texts: { welcome: 'Привет от проекта {site}!' },
    });

    await startHandler(mockCtx as unknown as BotContext);

    expect(mockCtx.reply).toHaveBeenCalledWith('Привет от проекта Dellshop.ru!');
  });

  it('should greet another project with the default welcome and its own name', async () => {
    mockCtx.project = { ...PROJECT, projectId: 8 };
    findProject.mockResolvedValue({
      ...PROJECT_ROW,
      id: 8,
      name: 'Другой магазин',
      publicKey: 'pk_00000000000000000000000000000008',
    });

    await startHandler(mockCtx as unknown as BotContext);

    expect(mockCtx.reply).toHaveBeenCalledWith(defaultWelcome('Другой магазин'));
    expect(findProject).toHaveBeenCalledWith(8);
  });

  it('should start onboarding', async () => {
    const { setOnboardingState } = await import('../../../services/onboarding.service.js');

    await startHandler(mockCtx as unknown as BotContext);

    expect(setOnboardingState).toHaveBeenCalledWith(
      PROJECT.projectId,
      BigInt(123456),
      expect.objectContaining({ step: 'awaiting_question' })
    );
  });

  it('should not reply when from is undefined', async () => {
    const ctxWithoutFrom: MockContext = {
      project: PROJECT,
      reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
    };

    await startHandler(ctxWithoutFrom as unknown as BotContext);

    expect(ctxWithoutFrom.reply).not.toHaveBeenCalled();
  });

  describe('payload handling', () => {
    it('should store redirect context when valid payload has data', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');
      const { logger } = await import('../../../utils/logger.js');

      vi.mocked(getRedirectData).mockResolvedValueOnce({
        status: 'found',
        data: {
          projectId: PROJECT.projectId,
          ip: '8.8.8.8',
          sourceUrl: 'https://example.com',
          city: 'Москва',
          geoipResponse: null,
          createdAt: '2025-12-27T12:00:00.000Z',
        },
      });

      const ctxWithPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: 'abc12345', // Valid 8-char hex
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithPayload as unknown as BotContext);

      expect(getRedirectData).toHaveBeenCalledWith('abc12345', PROJECT.projectId);
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ ip: '8.8.8.8', city: 'Москва' }),
        'User arrived from website redirect',
      );
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({
          step: 'awaiting_question',
          sourceUrl: 'https://example.com',
          sourceCity: 'Москва',
          ip: '8.8.8.8',
        }),
      );
    });

    it('should use default state when valid payload has no data', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');
      const { logger } = await import('../../../utils/logger.js');

      vi.mocked(getRedirectData).mockResolvedValueOnce({ status: 'notFound' });

      const ctxWithPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: 'deadbeef', // Valid 8-char hex
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithPayload as unknown as BotContext);

      expect(getRedirectData).toHaveBeenCalledWith('deadbeef', PROJECT.projectId);
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ payload: 'deadbeef' }),
        'No redirect data found for payload',
      );
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        { step: 'awaiting_question' },
      );
    });

    it('should refuse a site link of another project and start no onboarding', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');
      vi.mocked(getRedirectData).mockResolvedValueOnce({ status: 'otherProject' });
      mockCtx.match = 'abc12345';

      await startHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledTimes(1);
      expect(mockCtx.reply).toHaveBeenCalledWith(messages.startLink.siteInvalid);
      expect(messages.startLink.siteInvalid).not.toContain('веб-чат');
      expect(setOnboardingState).not.toHaveBeenCalled();
    });

    it('should refuse a site link of another project with the text of the project', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      vi.mocked(getRedirectData).mockResolvedValueOnce({ status: 'otherProject' });
      mockCtx.match = 'abc12345';
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: { 'startLink.siteInvalid': 'Ссылка с сайта не работает' },
      });

      await startHandler(mockCtx as unknown as BotContext);

      expect(mockCtx.reply).toHaveBeenCalledWith('Ссылка с сайта не работает');
    });

    it('should skip lookup for invalid payload format', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');

      vi.mocked(getRedirectData).mockClear();

      const ctxWithInvalidPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: 'not-valid-hex!', // Not 8-char hex
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithInvalidPayload as unknown as BotContext);

      expect(getRedirectData).not.toHaveBeenCalled();
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        { step: 'awaiting_question' },
      );
    });

    it('should skip lookup for too short payload', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');

      vi.mocked(getRedirectData).mockClear();

      const ctxWithShortPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: 'abc', // Too short
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithShortPayload as unknown as BotContext);

      expect(getRedirectData).not.toHaveBeenCalled();
    });

    it('should handle empty payload', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');

      vi.mocked(getRedirectData).mockClear();

      const ctxWithEmptyPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: '',
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithEmptyPayload as unknown as BotContext);

      expect(getRedirectData).not.toHaveBeenCalled();
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        { step: 'awaiting_question' },
      );
    });

    it('should handle redirect data with partial fields', async () => {
      const { getRedirectData } = await import('../../../http/routes/ask-support.js');
      const { setOnboardingState } = await import('../../../services/onboarding.service.js');

      vi.mocked(getRedirectData).mockResolvedValueOnce({
        status: 'found',
        data: {
          ip: '1.2.3.4',
          sourceUrl: null,
          city: null,
          geoipResponse: null,
          createdAt: '2025-12-27T12:00:00.000Z',
        },
      });

      const ctxWithPayload: MockContext = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: 'abc12345',
        from: {
          id: 123456,
          first_name: 'TestUser',
          is_bot: false,
        },
      };

      await startHandler(ctxWithPayload as unknown as BotContext);

      // Only ip should be set, not sourceUrl or sourceCity
      expect(setOnboardingState).toHaveBeenCalledWith(
        PROJECT.projectId,
        BigInt(123456),
        expect.objectContaining({
          step: 'awaiting_question',
          ip: '1.2.3.4',
        }),
      );

      // Verify sourceUrl and sourceCity are NOT in the call
      const call = vi.mocked(setOnboardingState).mock.calls[0];
      expect(call?.[2]).not.toHaveProperty('sourceUrl');
      expect(call?.[2]).not.toHaveProperty('sourceCity');
    });
  });

  describe('link token', () => {
    let sendToUser: Mock;
    let captureError: Mock;
    let linkedUser: User;
    let linkCtx: MockContext;

    beforeEach(async () => {
      sendToUser = (await import('../../../http/ws/connection-manager.js')).sendToUser as Mock;
      captureError = (await import('../../../config/sentry.js')).captureError as Mock;
      linkedUser = {
        id: 'user-1',
        tgUserId: 123456n,
        tgUsername: 'ivan',
        tgFirstName: 'Иван',
        webSessionId: 'session-1',
      } as User;
      const { processLinkToken } = await import('../../../services/web-chat.service.js');
      vi.mocked(processLinkToken).mockResolvedValue(linkedUser);
      linkCtx = {
        project: PROJECT,
        reply: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
        match: LINK_TOKEN,
        from: { id: 123456, first_name: 'Иван', username: 'ivan', is_bot: false } as never,
      };
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should tell the visitor channels about the linked account through the channel module', async () => {
      const notify = vi.spyOn(visitorChannels.WEB, 'notifyChannelLinked').mockResolvedValue();

      await startHandler(linkCtx as unknown as BotContext);

      expect(notify).toHaveBeenCalledWith(linkedUser, '@ivan');
    });

    it('should send the linked event to the widget with the username', async () => {
      await startHandler(linkCtx as unknown as BotContext);

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'channel_linked', { telegram: '@ivan' });
    });

    it('should use the first name when the account has no username', async () => {
      linkedUser.tgUsername = null;
      linkCtx.from = { id: 123456, first_name: 'Иван', is_bot: false };

      await startHandler(linkCtx as unknown as BotContext);

      expect(sendToUser).toHaveBeenCalledWith('user-1', 'channel_linked', { telegram: 'Иван' });
    });

    it('should send nothing to the widget when the visitor has no web session', async () => {
      linkedUser.webSessionId = null;

      await startHandler(linkCtx as unknown as BotContext);

      expect(sendToUser).not.toHaveBeenCalled();
    });

    it('should check the link against the project of the bot', async () => {
      const { processLinkToken } = await import('../../../services/web-chat.service.js');

      await startHandler(linkCtx as unknown as BotContext);

      expect(processLinkToken).toHaveBeenCalledWith(LINK_TOKEN, PROJECT.projectId, {
        tgUserId: 123456n,
        tgUsername: 'ivan',
        tgFirstName: 'Иван',
      });
    });

    it('should call the link invalid when it belongs to another project', async () => {
      const { processLinkToken } = await import('../../../services/web-chat.service.js');
      vi.mocked(processLinkToken).mockResolvedValue(null);

      await startHandler(linkCtx as unknown as BotContext);

      expect(linkCtx.reply).toHaveBeenCalledTimes(1);
      expect(linkCtx.reply).toHaveBeenCalledWith(messages.startLink.webChatInvalid);
      expect(sendToUser).not.toHaveBeenCalled();
    });

    it('should refuse an invalid link with the text of the project', async () => {
      const { processLinkToken } = await import('../../../services/web-chat.service.js');
      vi.mocked(processLinkToken).mockResolvedValue(null);
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: { 'startLink.webChatInvalid': 'Ссылка для привязки не работает' },
      });

      await startHandler(linkCtx as unknown as BotContext);

      expect(linkCtx.reply).toHaveBeenCalledWith('Ссылка для привязки не работает');
    });

    it('should welcome the linked visitor with the texts of the project', async () => {
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: {
          'webToTelegram.welcome': 'Добро пожаловать в {site}',
          'webToTelegram.askPhone': 'Оставьте телефон проекта',
        },
      });

      await startHandler(linkCtx as unknown as BotContext);

      expect(linkCtx.reply.mock.calls.map((call) => call[0])).toEqual([
        'Добро пожаловать в Dellshop.ru',
        'Оставьте телефон проекта',
      ]);
    });

    it('should keep talking to the user when the notification fails', async () => {
      const failure = new Error('Socket closed');
      vi.spyOn(visitorChannels.WEB, 'notifyChannelLinked').mockRejectedValue(failure);

      await startHandler(linkCtx as unknown as BotContext);

      expect(captureError).toHaveBeenCalledWith(
        failure,
        expect.objectContaining({ userId: 'user-1', channel: 'WEB' })
      );
      expect(linkCtx.reply).toHaveBeenCalledWith(messages.webToTelegram.welcome);
      expect(linkCtx.reply).toHaveBeenCalledWith(messages.webToTelegram.askPhone);
    });
  });
});
