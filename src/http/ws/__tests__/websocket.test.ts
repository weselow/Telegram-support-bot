import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Project, User } from '../../../generated/prisma/client.js';
import { messages } from '../../../config/messages.js';

/**
 * Обработчик сокета не экспортируется, поэтому тест подменяет Fastify: register
 * ничего не делает, get отдаёт функцию маршрута '/ws/chat' — её и зовёт тест.
 */
type SocketHandler = (socket: unknown, request: unknown) => Promise<void>;

const fakeFastify = {
  register: vi.fn().mockResolvedValue(undefined),
  addHook: vi.fn(),
  get: vi.fn((_path: string, _options: unknown, handler: SocketHandler) => handler),
};

vi.mock('../../utils/widget-project.js', () => ({
  resolveWidgetProject: vi.fn(),
  recordForeignOrigin: vi.fn(),
}));

// Сами правила проверки Origin — в websocket-cors.integration.test.ts. Здесь
// функции подменены, чтобы провести сокет по отказу с чужим Origin
vi.mock('../../../utils/cors.js', () => ({
  isOriginCheckEnabled: vi.fn(),
  isOriginAllowedForProject: vi.fn(),
}));

vi.mock('../../../db/repositories/user.repository.js', () => ({
  userRepository: { findByWebSessionId: vi.fn() },
}));

vi.mock('../../../db/repositories/message.repository.js', () => ({
  messageRepository: { getHistory: vi.fn(), createWebMessage: vi.fn() },
}));

// Тексты посетителю читает настоящий visitor-texts.service: подменена только база
vi.mock('../../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../connection-manager.js', () => ({
  addConnection: vi.fn(),
  cleanupInactiveConnections: vi.fn(),
  getAllConnections: vi.fn(() => []),
  removeConnection: vi.fn(),
  sendToSession: vi.fn(),
}));

vi.mock('../handler.js', () => ({
  handleWebSocketMessage: vi.fn(),
}));

vi.mock('../../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../config/sentry.js', () => ({
  captureError: vi.fn(),
}));

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

/** Проект без своих текстов: посетитель видит тексты из config/messages.json */
const PROJECT_ROW: Project = {
  id: 7,
  accountId: 3,
  name: 'Магазин',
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

const VISITOR: User = {
  id: 'user-1',
  projectId: 7,
  tgUserId: null,
  tgUsername: null,
  tgFirstName: null,
  webSessionId: SESSION_ID,
  topicId: null,
  cardMessageId: null,
  status: 'NEW',
  phone: null,
  sourceUrl: null,
  sourceCity: null,
  sourceIp: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};

const WELCOME_MESSAGE = { id: 'msg-1', createdAt: new Date('2026-12-11T10:00:00.000Z') };

describe('websocket', () => {
  let socketHandler: SocketHandler;
  let resolveWidgetProject: Mock;
  let recordForeignOrigin: Mock;
  let findByWebSessionId: Mock;
  let getHistory: Mock;
  let createWebMessage: Mock;
  let findProject: Mock;
  let sendToSession: Mock;
  let isOriginCheckEnabled: Mock;
  let isOriginAllowedForProject: Mock;

  /** Соединение нового посетителя: сессия без переписки */
  async function connect(): Promise<void> {
    await socketHandler(
      { on: vi.fn(), close: vi.fn() },
      { headers: {}, query: { session: SESSION_ID } }
    );
  }

  /** Приветствие, отправленное в сокет */
  function sentWelcome(): unknown {
    return sendToSession.mock.calls.find((call) => call[1] === 'message')?.[2];
  }

  beforeEach(async () => {
    vi.clearAllMocks();

    const { registerWebSocket } = await import('../websocket.js');
    await registerWebSocket(fakeFastify as unknown as FastifyInstance);
    socketHandler = fakeFastify.get.mock.results[0]?.value;
    // Интервалы ping и очистки живут до закрытия сервера — закрываем сразу
    (fakeFastify.addHook.mock.calls[0]?.[1] as () => void)();

    const widgetProject = await import('../../utils/widget-project.js');
    resolveWidgetProject = vi.mocked(widgetProject.resolveWidgetProject) as Mock;
    resolveWidgetProject.mockResolvedValue({
      id: 7,
      allowAnyOrigin: false,
      domains: [],
    });
    recordForeignOrigin = vi.mocked(widgetProject.recordForeignOrigin) as Mock;
    findByWebSessionId = (await import('../../../db/repositories/user.repository.js'))
      .userRepository.findByWebSessionId as Mock;
    findByWebSessionId.mockResolvedValue(VISITOR);
    const messageRepo = await import('../../../db/repositories/message.repository.js');
    getHistory = messageRepo.messageRepository.getHistory as Mock;
    getHistory.mockResolvedValue([]);
    createWebMessage = messageRepo.messageRepository.createWebMessage as Mock;
    createWebMessage.mockResolvedValue(WELCOME_MESSAGE);
    findProject = (await import('../../../db/repositories/project.repository.js')).projectRepository
      .findById as Mock;
    findProject.mockResolvedValue(PROJECT_ROW);
    const settingsRepo = await import('../../../db/repositories/service-settings.repository.js');
    (settingsRepo.serviceSettingsRepository.get as Mock).mockResolvedValue(null);
    sendToSession = (await import('../connection-manager.js')).sendToSession as Mock;
    const cors = await import('../../../utils/cors.js');
    isOriginCheckEnabled = vi.mocked(cors.isOriginCheckEnabled) as Mock;
    isOriginCheckEnabled.mockReturnValue(false);
    isOriginAllowedForProject = vi.mocked(cors.isOriginAllowedForProject) as Mock;
    isOriginAllowedForProject.mockReturnValue(true);
  });

  describe('origin of the connection', () => {
    it('should remember the site of a refused origin for the wizard', async () => {
      const socket = { on: vi.fn(), close: vi.fn() };
      isOriginCheckEnabled.mockReturnValue(true);
      isOriginAllowedForProject.mockReturnValue(false);

      await socketHandler(socket, { headers: { origin: 'https://foreign.example' }, query: {} });

      expect(recordForeignOrigin).toHaveBeenCalledWith(7, 'https://foreign.example');
      expect(socket.close).toHaveBeenCalledWith(4003, 'Origin not allowed');
    });
  });

  describe('welcome of the web chat', () => {
    it('should greet a new visitor with the default welcome and keep it in the history', async () => {
      await connect();

      expect(sentWelcome()).toEqual({
        id: 'msg-1',
        text: messages.webOnboarding.welcome,
        from: 'support',
        channel: 'web',
        timestamp: '2026-12-11T10:00:00.000Z',
      });
      expect(createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: messages.webOnboarding.welcome })
      );
      expect(findProject).toHaveBeenCalledWith(7);
    });

    it('should greet a new visitor with the welcome text of the project of the visitor', async () => {
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        texts: { 'webOnboarding.welcome': 'Привет виджету от {site}' },
      });

      await connect();

      expect(sentWelcome()).toEqual(expect.objectContaining({ text: 'Привет виджету от Магазин' }));
      expect(createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Привет виджету от Магазин' })
      );
    });

    it('should greet a new visitor with the greeting from the widget settings instead of the default welcome', async () => {
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        widgetSettings: { greeting: 'Здравствуйте! Я Анна.' },
        texts: { 'webOnboarding.welcome': 'Привет виджету от {site}' },
      });

      await connect();

      expect(sendToSession.mock.calls.filter((call) => call[1] === 'message')).toHaveLength(1);
      expect(sentWelcome()).toEqual(expect.objectContaining({ text: 'Здравствуйте! Я Анна.' }));
      expect(createWebMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Здравствуйте! Я Анна.' })
      );
    });

    it('should fill the placeholders of the greeting from the widget settings like the project texts', async () => {
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        widgetSettings: { greeting: 'Здравствуйте! Это {site}, {name}.' },
      });

      await connect();

      expect(sentWelcome()).toEqual(
        expect.objectContaining({ text: 'Здравствуйте! Это Магазин.' })
      );
    });

    it('should count a whitespace-only greeting from the widget settings as not set', async () => {
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        widgetSettings: { greeting: '   ' },
        texts: { 'webOnboarding.welcome': 'Привет виджету от {site}' },
      });

      await connect();

      expect(sentWelcome()).toEqual(expect.objectContaining({ text: 'Привет виджету от Магазин' }));
    });

    it('should take the web welcome of the project of the visitor, never the welcome of the personal chat', async () => {
      resolveWidgetProject.mockResolvedValue({ id: 8, allowAnyOrigin: false, domains: [] });
      findByWebSessionId.mockResolvedValue({ ...VISITOR, projectId: 8 });
      findProject.mockResolvedValue({
        ...PROJECT_ROW,
        id: 8,
        texts: { welcome: 'Это приветствие лички, не виджета' },
      });

      await connect();

      expect(findProject).toHaveBeenCalledWith(8);
      expect(sentWelcome()).toEqual(
        expect.objectContaining({ text: messages.webOnboarding.welcome })
      );
    });
  });
});
