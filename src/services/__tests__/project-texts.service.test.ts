import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ServiceSettings } from '../../generated/prisma/client.js';

const { store } = vi.hoisted(() => ({
  store: {
    settings: null as ServiceSettings | null,
    project: {
      id: 7,
      accountId: 3,
      name: 'Магазин',
      publicKey: 'pk_0123456789abcdef0123456789abcdef',
      timezone: null,
      allowAnyOrigin: false,
      slaFirstReminderMinutes: null,
      slaSecondReminderMinutes: null,
      slaEscalationMinutes: null,
      autocloseDays: null,
      escalationTgUserId: null,
      widgetSettings: null,
      texts: null as unknown,
      wizardSteps: null,
      createdAt: new Date('2026-12-10T12:00:00.000Z'),
      updatedAt: new Date('2026-12-10T12:00:00.000Z'),
    } as Project,
  },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: {
    get: vi.fn(() => Promise.resolve(store.settings)),
  },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    updateTexts: vi.fn((_id: number, texts: unknown) => {
      store.project = { ...store.project, texts: texts as Project['texts'] };
      return Promise.resolve(store.project);
    }),
  },
}));

import {
  getProjectTextsView,
  parseProjectTexts,
  saveProjectTexts,
} from '../project-texts.service.js';
import { CALLBACK_ANSWER_MAX_LENGTH, VISITOR_TEXT_KEYS } from '../visitor-texts.service.js';
import { SERVICE_TEXT_MAX_LENGTH } from '../service-settings.service.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { logger } from '../../utils/logger.js';
import { messages } from '../../config/messages.js';

const SETTINGS: ServiceSettings = {
  id: 1,
  texts: null,
  substitutions: null,
  updatedAt: new Date('2026-12-11T00:00:00.000Z'),
};

function withTexts(key: string, text: string): ServiceSettings {
  return { ...SETTINGS, texts: { [key]: text } };
}

describe('project-texts.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.settings = SETTINGS;
    store.project = { ...store.project, texts: null };
  });

  describe('getProjectTextsView', () => {
    it('should return changed false and the service text when the project has no own text', async () => {
      store.settings = withTexts('welcome', 'Привет от сервиса');

      const view = await getProjectTextsView(store.project);

      expect(view.texts.find((text) => text.key === 'welcome')).toEqual({
        key: 'welcome',
        group: 'Приветствие',
        text: 'Привет от сервиса',
        defaultText: 'Привет от сервиса',
        changed: false,
      });
    });

    it('should take the default text from config/messages.json when the service has no text', async () => {
      const view = await getProjectTextsView(store.project);

      expect(view.texts.find((text) => text.key === 'ticketCreated')).toEqual({
        key: 'ticketCreated',
        group: 'Обращение принято и закрыто',
        text: messages.ticketCreated,
        defaultText: messages.ticketCreated,
        changed: false,
      });
    });

    it('should return the own text of the project with changed true', async () => {
      store.settings = withTexts('welcome', 'Привет от сервиса');
      store.project = { ...store.project, texts: { welcome: 'Привет от проекта' } };

      const view = await getProjectTextsView(store.project);

      expect(view.texts.find((text) => text.key === 'welcome')).toEqual({
        key: 'welcome',
        group: 'Приветствие',
        text: 'Привет от проекта',
        defaultText: 'Привет от сервиса',
        changed: true,
      });
    });

    it('should name the groups in the order of the mockup and give each key one group', async () => {
      const view = await getProjectTextsView(store.project);

      const groups = [...new Set(view.texts.map((text) => text.group))];
      expect(groups).toEqual([
        'Приветствие',
        'Просьба оставить телефон',
        'Обращение принято и закрыто',
        'Если что-то пошло не так',
        'Ответы на кнопки',
        'Прочее',
      ]);
      const inGroup = (title: string) => view.texts.filter((text) => text.group === title);
      expect(inGroup('Приветствие').map((text) => text.key)).toEqual(['welcome']);
      expect(inGroup('Просьба оставить телефон').map((text) => text.key)).toEqual([
        'onboarding.askPhoneNew',
        'onboarding.askPhoneExisting',
        'onboarding.askPhoneChange',
        'onboarding.phoneSaved',
        'onboarding.phoneSkipped',
        'onboarding.phoneConfirmed',
        'onboarding.phoneUpdated',
        'phone.requestWithPhone',
        'phone.requestWithoutPhone',
        'phone.sendContact',
        'phone.wrongContact',
        'phone.noTicket',
        'phone.alreadySaved',
        'phone.updated',
      ]);
      expect(inGroup('Обращение принято и закрыто').map((text) => text.key)).toEqual([
        'onboarding.ticketCreated',
        'ticketCreated',
        'autoclose.client',
      ]);
      expect(inGroup('Если что-то пошло не так').map((text) => text.key)).toEqual([
        'deliveryFailed',
        'rateLimitError',
        'technicalError',
        'unsupportedMessageType',
        'ticketCreateError',
      ]);
      expect(inGroup('Ответы на кнопки').map((text) => text.key)).toEqual([
        'callbacks.thanksClosed',
        'callbacks.alreadyClosed',
        'callbacks.closeError',
        'callbacks.ticketNotFound',
        'callbacks.notYourTicket',
        'callbacks.phoneConfirmed',
        'callbacks.userNotFound',
        'callbacks.unknownCommand',
      ]);
    });

    it('should show every key once, except the welcome of the site chat', async () => {
      const view = await getProjectTextsView(store.project);

      const keys = view.texts.map((text) => text.key);
      expect([...keys].sort()).toEqual(
        VISITOR_TEXT_KEYS.filter((key) => key !== 'webOnboarding.welcome').sort()
      );
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('should not show the welcome of the site chat even when the project has its own', async () => {
      store.project = { ...store.project, texts: { 'webOnboarding.welcome': 'Своё приветствие' } };

      const view = await getProjectTextsView(store.project);

      expect(view.texts.map((text) => text.key)).not.toContain('webOnboarding.welcome');
    });

    it('should put a key outside the groups into «Прочее»', async () => {
      const view = await getProjectTextsView(store.project);

      const other = view.texts.filter((text) => text.group === 'Прочее');
      expect(other.map((text) => text.key)).toEqual([
        'webOnboarding.ticketCreated',
        'webOnboarding.askPhone',
        'webToTelegram.welcome',
        'webToTelegram.askPhone',
        'startLink.siteInvalid',
        'startLink.webChatInvalid',
      ]);
    });
  });

  describe('saveProjectTexts', () => {
    it('should keep the own text of a key that is not in the request', async () => {
      store.project = { ...store.project, texts: { welcome: 'Свой', deliveryFailed: 'Не дошло' } };

      await saveProjectTexts(store.project, { welcome: 'Новый' });

      expect(projectRepository.updateTexts).toHaveBeenCalledWith(7, {
        welcome: 'Новый',
        deliveryFailed: 'Не дошло',
      });
    });

    it('should remove the own text when the field is empty', async () => {
      store.project = { ...store.project, texts: { welcome: 'Свой', deliveryFailed: 'Не дошло' } };

      await saveProjectTexts(store.project, { welcome: '' });

      expect(projectRepository.updateTexts).toHaveBeenCalledWith(7, { deliveryFailed: 'Не дошло' });
    });

    it('should not store a text that is the same as the text of the service', async () => {
      store.settings = withTexts('welcome', 'Привет от сервиса');

      const view = await saveProjectTexts(store.project, { welcome: 'Привет от сервиса' });

      expect(projectRepository.updateTexts).toHaveBeenCalledWith(7, {});
      expect(view.texts.find((text) => text.key === 'welcome')).toMatchObject({ changed: false });
    });

    it('should not touch the project when there is nothing to save', async () => {
      await saveProjectTexts(store.project, {});

      expect(projectRepository.updateTexts).not.toHaveBeenCalled();
    });

    it('should drop a stored value that is not a text', async () => {
      store.project = { ...store.project, texts: { welcome: 'Свой', 'phone.updated': 42 } };

      await saveProjectTexts(store.project, { welcome: 'Новый' });

      expect(projectRepository.updateTexts).toHaveBeenCalledWith(7, { welcome: 'Новый' });
    });

    it('should return the fresh view', async () => {
      const view = await saveProjectTexts(store.project, { welcome: 'Новый привет' });

      expect(view.texts.find((text) => text.key === 'welcome')).toMatchObject({
        text: 'Новый привет',
        changed: true,
      });
    });

    it('should log which texts were saved and which were removed', async () => {
      store.project = { ...store.project, texts: { deliveryFailed: 'Не дошло' } };

      await saveProjectTexts(store.project, { welcome: 'Новый', deliveryFailed: '' });

      expect(logger.info).toHaveBeenCalledWith(
        { projectId: 7, accountId: 3, saved: ['welcome'], removed: ['deliveryFailed'] },
        'Project texts saved'
      );
    });
  });

  describe('parseProjectTexts', () => {
    it('should cut the spaces at the edges and keep an empty text', () => {
      expect(parseProjectTexts({ texts: { welcome: '  Привет  ', deliveryFailed: '' } })).toEqual({
        status: 'ok',
        texts: { welcome: 'Привет', deliveryFailed: '' },
      });
    });

    it.each([
      ['a body that is not an object', null, 'body'],
      ['missing texts', {}, 'texts'],
      ['texts that are not an object', { texts: 'Привет' }, 'texts'],
      ['an unknown text key', { texts: { 'autoclose.topic': 'Текст' } }, 'texts.autoclose.topic'],
      ['a text that is not a string', { texts: { welcome: 5 } }, 'texts.welcome'],
      ['a text with a hidden character', { texts: { welcome: 'При\u200bвет' } }, 'texts.welcome'],
      [
        'a too long text',
        { texts: { welcome: 'х'.repeat(SERVICE_TEXT_MAX_LENGTH + 1) } },
        'texts.welcome',
      ],
    ])('should refuse %s and name the field', (_name, body, field) => {
      expect(parseProjectTexts(body)).toEqual({ status: 'invalid', field });
    });

    it('should refuse a text with an unknown placeholder and name it', () => {
      expect(
        parseProjectTexts({ texts: { welcome: 'Привет, {imya}!', ticketCreated: '{x}' } })
      ).toEqual({
        status: 'unknown_placeholders',
        texts: { welcome: ['imya'], ticketCreated: ['x'] },
      });
    });

    it('should refuse an unclosed brace, a text of placeholders only and a long callback answer', () => {
      expect(
        parseProjectTexts({
          texts: {
            welcome: 'Здравствуйте, {name',
            ticketCreated: '{name} {phone}',
            'callbacks.thanksClosed': 'а'.repeat(CALLBACK_ANSWER_MAX_LENGTH + 1),
          },
        })
      ).toEqual({
        status: 'broken',
        texts: {
          welcome: [{ kind: 'unclosed_brace' }],
          ticketCreated: [{ kind: 'placeholders_only' }],
          'callbacks.thanksClosed': [{ kind: 'too_long', limit: CALLBACK_ANSWER_MAX_LENGTH }],
        },
      });
    });

    it('should keep an empty text out of the checks', () => {
      const parsed = parseProjectTexts({ texts: { welcome: '   ', 'callbacks.thanksClosed': '' } });

      expect(parsed).toEqual({
        status: 'ok',
        texts: { welcome: '', 'callbacks.thanksClosed': '' },
      });
    });

    it('should refuse the welcome of the site chat', () => {
      const body = { texts: { 'webOnboarding.welcome': 'Своё приветствие' } };

      expect(parseProjectTexts(body)).toEqual({ status: 'edited_elsewhere' });
      expect(parseProjectTexts({ texts: { 'webOnboarding.welcome': '' } })).toEqual({
        status: 'edited_elsewhere',
      });
    });
  });
});
