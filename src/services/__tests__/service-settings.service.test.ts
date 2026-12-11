import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Project, ServiceSettings } from '../../generated/prisma/client.js';

const { store } = vi.hoisted(() => ({
  store: {
    settings: null as ServiceSettings | null,
    projects: [] as Pick<Project, 'id' | 'name' | 'texts'>[],
  },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: {
    get: vi.fn(() => Promise.resolve(store.settings)),
    save: vi.fn((data: { texts: unknown; substitutions: unknown }) => {
      store.settings = {
        id: 1,
        texts: data.texts as ServiceSettings['texts'],
        substitutions: data.substitutions as ServiceSettings['substitutions'],
        updatedAt: new Date('2026-12-11T00:00:00.000Z'),
      };
      return Promise.resolve(store.settings);
    }),
  },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: {
    findById: vi.fn((id: number) =>
      Promise.resolve(store.projects.find((project) => project.id === id) ?? null)
    ),
    findAllTexts: vi.fn(() =>
      Promise.resolve(store.projects.map(({ id, texts }) => ({ id, texts })))
    ),
  },
}));

import {
  getServiceSettingsView,
  parseServiceSettings,
  saveServiceSettings,
  SUBSTITUTION_MAX_LENGTH,
  type ServiceSettingsInput,
} from '../service-settings.service.js';
import {
  getVisitorText,
  SERVICE_TEXT_MAX_LENGTH,
  VISITOR_TEXT_KEYS,
} from '../visitor-texts.service.js';
import { serviceSettingsRepository } from '../../db/repositories/service-settings.repository.js';
import { logger } from '../../utils/logger.js';
import { messages } from '../../config/messages.js';

const SUBSTITUTIONS = { service: 'Чат поддержки', help: '@chat_support_service_bot' };

function input(texts: ServiceSettingsInput['texts']): ServiceSettingsInput {
  return { substitutions: SUBSTITUTIONS, texts };
}

describe('service-settings.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.settings = null;
    store.projects = [
      { id: 1, name: 'Мебель Дом', texts: null },
      { id: 2, name: 'Кухни Волга', texts: { welcome: 'Свой привет {site}' } },
      { id: 3, name: 'Двери', texts: { welcome: '   ', 'phone.updated': 'Готово' } },
    ];
  });

  describe('getServiceSettingsView', () => {
    it('should return file texts, empty substitutions and project counts when nothing is saved', async () => {
      const view = await getServiceSettingsView();

      expect(view.projectCount).toBe(3);
      expect(view.substitutions).toEqual({ service: '', help: '' });
      expect(view.texts.map((text) => text.key)).toEqual([...VISITOR_TEXT_KEYS]);
      expect(view.texts.find((text) => text.key === 'welcome')).toEqual({
        key: 'welcome',
        text: messages.welcome,
        defaultText: messages.welcome,
        customProjects: 1,
      });
      expect(view.texts.find((text) => text.key === 'phone.updated')?.customProjects).toBe(1);
      expect(view.texts.find((text) => text.key === 'deliveryFailed')?.customProjects).toBe(0);
    });

    it('should return service texts and substitutions over the file', async () => {
      store.settings = {
        id: 1,
        texts: { deliveryFailed: 'Не дошло' },
        substitutions: { service: 'Помощь', help: 42 },
        updatedAt: new Date(),
      };

      const view = await getServiceSettingsView();

      expect(view.substitutions).toEqual({ service: 'Помощь', help: '' });
      expect(view.texts.find((text) => text.key === 'deliveryFailed')).toMatchObject({
        text: 'Не дошло',
        defaultText: messages.deliveryFailed,
      });
    });
  });

  describe('saveServiceSettings', () => {
    it('should show a new service text in a project without its own text and not in a project with one', async () => {
      await saveServiceSettings(
        9,
        input({ welcome: 'Здравствуйте! Это {service}, проект {site}.' })
      );

      await expect(getVisitorText(1, 'welcome')).resolves.toBe(
        'Здравствуйте! Это Чат поддержки, проект Мебель Дом.'
      );
      await expect(getVisitorText(2, 'welcome')).resolves.toBe('Свой привет Кухни Волга');
      await expect(getVisitorText(3, 'welcome')).resolves.toBe(
        'Здравствуйте! Это Чат поддержки, проект Двери.'
      );
    });

    it('should store only texts that differ from the file and only filled substitutions', async () => {
      await saveServiceSettings(9, {
        substitutions: { service: 'Чат', help: '' },
        texts: { welcome: messages.welcome, deliveryFailed: '', technicalError: 'Сбой' },
      });

      expect(serviceSettingsRepository.save).toHaveBeenCalledWith({
        texts: { technicalError: 'Сбой' },
        substitutions: { service: 'Чат' },
      });
    });

    it('should return the fresh view and log who saved which texts', async () => {
      const view = await saveServiceSettings(9, input({ technicalError: 'Сбой' }));

      expect(view.substitutions).toEqual(SUBSTITUTIONS);
      expect(view.texts.find((text) => text.key === 'technicalError')?.text).toBe('Сбой');
      expect(logger.info).toHaveBeenCalledWith(
        { accountId: 9, changedTexts: ['technicalError'] },
        'Service settings saved'
      );
    });
  });

  describe('parseServiceSettings', () => {
    const body = (texts: unknown, substitutions: unknown = SUBSTITUTIONS) => ({
      substitutions,
      texts,
    });

    it('should accept and trim texts and substitutions', () => {
      expect(
        parseServiceSettings(
          body({ welcome: '  Привет, {name}!\n\nПишите.  ' }, { service: ' Чат ', help: '' })
        )
      ).toEqual({
        status: 'ok',
        input: {
          substitutions: { service: 'Чат', help: '' },
          texts: { welcome: 'Привет, {name}!\n\nПишите.' },
        },
      });
    });

    it('should refuse a text with an unknown placeholder and name it', () => {
      expect(
        parseServiceSettings(
          body({ welcome: 'Привет, {imya}! {site} {imya}', ticketCreated: '{x}' })
        )
      ).toEqual({
        status: 'unknown_placeholders',
        texts: { welcome: ['imya'], ticketCreated: ['x'] },
      });
    });

    it.each([
      ['a body that is not an object', null, 'body'],
      ['missing substitutions', { texts: {} }, 'substitutions'],
      [
        'a substitution that is not a string',
        body({}, { service: 1, help: '' }),
        'substitutions.service',
      ],
      [
        'a too long substitution',
        body({}, { service: '', help: 'х'.repeat(SUBSTITUTION_MAX_LENGTH + 1) }),
        'substitutions.help',
      ],
      [
        'a substitution with a line break',
        body({}, { service: 'а\nб', help: '' }),
        'substitutions.service',
      ],
      ['missing texts', { substitutions: SUBSTITUTIONS }, 'texts'],
      ['an unknown text key', body({ 'autoclose.topic': 'Текст' }), 'texts.autoclose.topic'],
      ['a text that is not a string', body({ welcome: 5 }), 'texts.welcome'],
      [
        'a too long text',
        body({ welcome: 'х'.repeat(SERVICE_TEXT_MAX_LENGTH + 1) }),
        'texts.welcome',
      ],
      ['a text with a hidden character', body({ welcome: 'При\u200bвет' }), 'texts.welcome'],
    ])('should refuse %s', (_name, value, field) => {
      expect(parseServiceSettings(value)).toEqual({ status: 'invalid', field });
    });

    it('should report texts that cannot be sent as written', () => {
      const result = parseServiceSettings(
        body({
          welcome: 'Здравствуйте, {name',
          ticketCreated: '{name}',
          'callbacks.thanksClosed': 'х'.repeat(201),
        })
      );

      expect(result).toEqual({
        status: 'broken',
        texts: {
          welcome: [{ kind: 'unclosed_brace' }],
          ticketCreated: [{ kind: 'placeholders_only' }],
          'callbacks.thanksClosed': [{ kind: 'too_long', limit: 200 }],
        },
      });
    });

    it('should report unknown placeholders before other problems', () => {
      const result = parseServiceSettings(body({ welcome: '{nope} {', ticketCreated: '{' }));

      expect(result.status).toBe('unknown_placeholders');
    });
  });
});
