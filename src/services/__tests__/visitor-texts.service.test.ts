import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { messages } from '../../config/messages.js';
import {
  CALLBACK_ANSWER_MAX_LENGTH,
  VISITOR_PLACEHOLDERS,
  VISITOR_TEXT_KEYS,
  findVisitorTextProblems,
  getVisitorText,
  renderVisitorText,
  resolveVisitorTemplate,
  validateVisitorTemplate,
} from '../visitor-texts.service.js';

vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn() },
}));

vi.mock('../../db/repositories/service-settings.repository.js', () => ({
  serviceSettingsRepository: { get: vi.fn() },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/** Содержимое config/messages.json — сверки с файлом идут без участия сервиса */
const FILE_MESSAGES: unknown = JSON.parse(
  readFileSync(join(process.cwd(), 'config', 'messages.json'), 'utf-8')
);

/** Значение config/messages.json по точечному ключу */
function fileText(key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => {
    return typeof node === 'object' && node !== null
      ? (node as Record<string, unknown>)[part]
      : undefined;
  }, FILE_MESSAGES);
}

describe('visitor-texts.service', () => {
  describe('resolveVisitorTemplate', () => {
    it('should return the text of the project when the project has one', () => {
      const template = resolveVisitorTemplate('welcome', {
        projectTexts: { welcome: 'Привет от проекта' },
        serviceTexts: { welcome: 'Привет от сервиса' },
      });

      expect(template).toBe('Привет от проекта');
    });

    it('should return the text as written, placeholders included', () => {
      const template = resolveVisitorTemplate('welcome', {
        projectTexts: { welcome: 'Привет, {name}' },
        serviceTexts: null,
      });

      expect(template).toBe('Привет, {name}');
    });

    it('should return the text of the service when the project has none', () => {
      const template = resolveVisitorTemplate('welcome', {
        projectTexts: null,
        serviceTexts: { welcome: 'Привет от сервиса' },
      });

      expect(template).toBe('Привет от сервиса');
    });

    it('should return the text from config/messages.json when neither has one', () => {
      const template = resolveVisitorTemplate('welcome', {
        projectTexts: null,
        serviceTexts: null,
      });

      expect(template).toBe(messages.welcome);
    });

    it('should find a nested key in the texts of the service', () => {
      const template = resolveVisitorTemplate('onboarding.askPhoneExisting', {
        projectTexts: {},
        serviceTexts: { 'onboarding.askPhoneExisting': 'Ваш номер: {phone}' },
      });

      expect(template).toBe('Ваш номер: {phone}');
    });

    it('should take every key from config/messages.json when both layers are empty', () => {
      for (const key of VISITOR_TEXT_KEYS) {
        const template = resolveVisitorTemplate(key, { projectTexts: null, serviceTexts: null });

        expect(template, key).toBe(fileText(key));
      }
    });

    it.each(['', '   '])('should go to the service when the project text is %j', (welcome) => {
      const template = resolveVisitorTemplate('welcome', {
        projectTexts: { welcome },
        serviceTexts: { welcome: 'Привет от сервиса' },
      });

      expect(template).toBe('Привет от сервиса');
    });

    it.each([[null], [42], [['Привет']], [{}]])(
      'should go to the service when the project text is %j',
      (welcome) => {
        const template = resolveVisitorTemplate('welcome', {
          projectTexts: { welcome },
          serviceTexts: { welcome: 'Привет от сервиса' },
        });

        expect(template).toBe('Привет от сервиса');
      }
    );

    it.each([[null], [[]], ['Привет'], [42]])(
      'should go to the service when the project texts are %j',
      (projectTexts) => {
        const template = resolveVisitorTemplate('welcome', {
          projectTexts,
          serviceTexts: { welcome: 'Привет от сервиса' },
        });

        expect(template).toBe('Привет от сервиса');
      }
    );

    it.each([[null], [[]], ['Привет'], [42]])(
      'should take the text from config/messages.json when the service texts are %j',
      (serviceTexts) => {
        const template = resolveVisitorTemplate('welcome', { projectTexts: null, serviceTexts });

        expect(template).toBe(messages.welcome);
      }
    );
  });

  describe('validateVisitorTemplate', () => {
    it('should return an unknown placeholder', () => {
      expect(validateVisitorTemplate('Здравствуйте, {username}!')).toEqual(['username']);
    });

    it('should return each unknown placeholder once', () => {
      expect(validateVisitorTemplate('{city}, {street}, ещё раз {city}')).toEqual([
        'city',
        'street',
      ]);
    });

    it.each(['{имя}', '{ имя }'])('should return a name written as %j', (placeholder) => {
      expect(validateVisitorTemplate(`Привет, ${placeholder}`)).toEqual([placeholder.slice(1, -1)]);
    });

    it('should return nothing for the allowed placeholders', () => {
      expect(validateVisitorTemplate('{name}, {site}, {phone}, {days}, {service}, {help}')).toEqual(
        []
      );
    });

    it('should return nothing for a text without placeholders', () => {
      expect(validateVisitorTemplate('Напишите вопрос.')).toEqual([]);
    });
  });

  describe('findVisitorTextProblems', () => {
    it('should return nothing for a text that can be sent', () => {
      expect(findVisitorTextProblems('welcome', 'Здравствуйте, {name}! Это {site}.')).toEqual([]);
    });

    it('should return nothing for an empty text', () => {
      expect(findVisitorTextProblems('welcome', '')).toEqual([]);
    });

    it('should return an unknown placeholder with each of its names once', () => {
      expect(
        findVisitorTextProblems('welcome', 'Здравствуйте, {imya}! И ещё {imya} и {city}.')
      ).toEqual([{ kind: 'unknown_placeholders', names: ['imya', 'city'] }]);
    });

    it.each([
      ['a placeholder without the closing brace', 'Здравствуйте, {name'],
      ['a lone opening brace', 'Скобка: {'],
      ['a doubled opening brace', '{{name}'],
      ['an opening brace after a placeholder', '{name}: смотрите {тут'],
    ])('should return an unclosed brace for %s', (_name, text) => {
      expect(findVisitorTextProblems('welcome', text)).toEqual([{ kind: 'unclosed_brace' }]);
    });

    it.each([
      ['a closing brace without an opening one', 'Скобка } и {name}'],
      ['braces of a closed placeholder', 'Здравствуйте, {name}!'],
    ])('should not return an unclosed brace for %s', (_name, text) => {
      expect(findVisitorTextProblems('welcome', text)).toEqual([]);
    });

    it.each([
      ['one placeholder', '{name}'],
      ['a placeholder with spaces around', '  {name}  '],
      ['two placeholders', '{name} {phone}'],
    ])('should return placeholders only for %s', (_name, text) => {
      expect(findVisitorTextProblems('welcome', text)).toEqual([{ kind: 'placeholders_only' }]);
    });

    it('should accept a text with words besides placeholders', () => {
      expect(findVisitorTextProblems('welcome', '{name}, опишите проблему.')).toEqual([]);
    });

    it('should return too long for a callback answer over the limit of Telegram', () => {
      const text = 'а'.repeat(CALLBACK_ANSWER_MAX_LENGTH + 1);
      expect(findVisitorTextProblems('callbacks.thanksClosed', text)).toEqual([
        { kind: 'too_long', limit: CALLBACK_ANSWER_MAX_LENGTH },
      ]);
    });

    it('should accept a callback answer of exactly the limit', () => {
      const text = 'а'.repeat(CALLBACK_ANSWER_MAX_LENGTH);
      expect(findVisitorTextProblems('callbacks.thanksClosed', text)).toEqual([]);
    });

    it('should not hold other texts to the limit of a callback answer', () => {
      const text = 'а'.repeat(CALLBACK_ANSWER_MAX_LENGTH + 1);
      expect(findVisitorTextProblems('welcome', text)).toEqual([]);
    });

    it('should return every problem of a text', () => {
      expect(findVisitorTextProblems('callbacks.thanksClosed', '{imya} {name')).toEqual([
        { kind: 'unknown_placeholders', names: ['imya'] },
        { kind: 'unclosed_brace' },
      ]);
    });

    it('should name the limit of Telegram for a callback answer as 200 characters', () => {
      expect(CALLBACK_ANSWER_MAX_LENGTH).toBe(200);
    });
  });

  describe('renderVisitorText', () => {
    it('should put the values in place of the placeholders', () => {
      const text = renderVisitorText('Ваш номер: {phone}. Ждать дней: {days}', {
        phone: '+79990000000',
        days: 7,
      });

      expect(text).toBe('Ваш номер: +79990000000. Ждать дней: 7');
    });

    it('should drop a placeholder that has no value', () => {
      expect(renderVisitorText('Обновили: {phone}', {})).toBe('Обновили:');
    });

    it('should close the gaps left by a dropped placeholder', () => {
      const text = renderVisitorText('Здравствуйте, {name}! Ваш номер {phone} сохранён.', {});

      expect(text).toBe('Здравствуйте! Ваш номер сохранён.');
    });

    it('should remove the space before a comma and a period left by a dropped placeholder', () => {
      expect(renderVisitorText('Запрос {phone} , показан {days}.', {})).toBe('Запрос, показан.');
    });

    it('should drop the sign that led to a dropped placeholder', () => {
      expect(renderVisitorText('Здравствуйте, {name}! Как дела?', {})).toBe(
        'Здравствуйте! Как дела?'
      );
      expect(renderVisitorText('У нас сохранён ваш номер: {phone}. Он актуален?', {})).toBe(
        'У нас сохранён ваш номер. Он актуален?'
      );
    });

    it('should not start with the sign that led to a dropped placeholder', () => {
      expect(renderVisitorText('{name}, опишите проблему.', {})).toBe('опишите проблему.');
    });

    it('should keep the sign when words follow it', () => {
      expect(renderVisitorText('Спасибо, {name}, что написали.', {})).toBe(
        'Спасибо, что написали.'
      );
    });

    it('should keep the paragraph breaks of the text', () => {
      const text = renderVisitorText('Телефон: {phone}\n\nПодтвердите, что он актуален.', {});

      expect(text).toBe('Телефон:\n\nПодтвердите, что он актуален.');
    });

    it('should not touch signs that are not separators', () => {
      const text = 'Напишите вопрос — обычно отвечаем за 15 минут. Нажмите «Да»';

      expect(renderVisitorText(text, {})).toBe(text);
    });

    it('should keep smileys as written', () => {
      const text = 'Хорошо, :) Напишите нам ;)...';

      expect(renderVisitorText(text, {})).toBe(text);
    });

    it('should keep the indentation of the lines', () => {
      const text = 'Список:\n  1. Первое\n  2. Второе';

      expect(renderVisitorText(text, {})).toBe(text);
    });

    it('should drop a placeholder that is not allowed', () => {
      expect(renderVisitorText('Ваш телефон: {phoneNumber}', { phone: '+79990000000' })).toBe(
        'Ваш телефон:'
      );
    });

    it('should keep a space before a sign written by the owner', () => {
      expect(renderVisitorText('Подождите ...', {})).toBe('Подождите ...');
    });

    it('should keep double spaces and the edges of the text as written', () => {
      const text = '  Срочно  отвечаем!\n';

      expect(renderVisitorText(text, {})).toBe(text);
    });

    it('should not touch the text around a placeholder that has a value', () => {
      expect(renderVisitorText('Подождите ...  Номер: {phone} .', { phone: '123' })).toBe(
        'Подождите ...  Номер: 123 .'
      );
    });

    it('should straighten only the place of a dropped placeholder', () => {
      expect(renderVisitorText('Подождите ...  Номер: {phone} .', {})).toBe(
        'Подождите ...  Номер.'
      );
    });
  });

  describe('VISITOR_TEXT_KEYS', () => {
    it('should name the keys the owner may change, and only those', () => {
      expect([...VISITOR_TEXT_KEYS]).toEqual([
        'welcome',
        'onboarding.ticketCreated',
        'onboarding.askPhoneNew',
        'onboarding.askPhoneExisting',
        'onboarding.askPhoneChange',
        'onboarding.keepOldPhoneHint',
        'onboarding.phoneSaved',
        'onboarding.phoneSkipped',
        'onboarding.phoneConfirmed',
        'onboarding.phoneUpdated',
        'webOnboarding.welcome',
        'webOnboarding.ticketCreated',
        'webOnboarding.askPhone',
        'webToTelegram.welcome',
        'webToTelegram.askPhone',
        'startLink.siteInvalid',
        'startLink.webChatInvalid',
        'ticketCreated',
        'ticketCreateError',
        'deliveryFailed',
        'rateLimitError',
        'technicalError',
        'unsupportedMessageType',
        'phone.requestWithPhone',
        'phone.requestWithoutPhone',
        'phone.sendContact',
        'phone.wrongContact',
        'phone.noTicket',
        'phone.alreadySaved',
        'phone.updated',
        'autoclose.client',
        'callbacks.ticketNotFound',
        'callbacks.notYourTicket',
        'callbacks.userNotFound',
        'callbacks.alreadyClosed',
        'callbacks.thanksClosed',
        'callbacks.closeError',
        'callbacks.phoneConfirmed',
        'callbacks.unknownCommand',
      ]);
    });

    // Оба текста уходят сотрудникам в группу поддержки, посетитель их не видит:
    // reopened отправляет reopenTicket (services/status.service.ts),
    // resolve.clientClosed — обработчик кнопки закрытия (bot/handlers/resolve.ts).
    // Владелец проекта меняет только то, что видит его посетитель.
    it('should leave out the texts that go to the staff group', () => {
      expect(VISITOR_TEXT_KEYS).not.toContain('reopened');
      expect(VISITOR_TEXT_KEYS).not.toContain('resolve.clientClosed');
    });

    // Три ответа на кнопки статусов в группе поддержки уходят сотрудникам
    // (bot/handlers/callback.ts); statusChanged ещё и с подстановкой {status},
    // которой у текстов посетителя нет.
    it('should leave out the callback answers that go to the staff group', () => {
      expect(VISITOR_TEXT_KEYS).not.toContain('callbacks.statusChanged');
      expect(VISITOR_TEXT_KEYS).not.toContain('callbacks.statusAlreadySet');
      expect(VISITOR_TEXT_KEYS).not.toContain('callbacks.statusChangeError');
    });

    it('should point every key to a string in config/messages.json', () => {
      for (const key of VISITOR_TEXT_KEYS) {
        expect(typeof fileText(key), key).toBe('string');
      }
    });

    it('should have file texts that pass validateVisitorTemplate', () => {
      for (const key of VISITOR_TEXT_KEYS) {
        expect(validateVisitorTemplate(fileText(key) as string), key).toEqual([]);
      }
    });

    it('should keep the file texts as written when the placeholders have values', () => {
      const values = {
        name: 'Иван',
        site: 'example.ru',
        phone: '+79990000000',
        days: 7,
        service: 'Сервис',
        help: 'помощь',
      };

      for (const key of VISITOR_TEXT_KEYS) {
        const expected = String(fileText(key)).replace(
          /\{(\w+)\}/g,
          (_match: string, name: string) => values[name as keyof typeof values]
        );

        expect(renderVisitorText(fileText(key) as string, values), key).toBe(expected);
      }
    });
  });

  describe('VISITOR_PLACEHOLDERS', () => {
    it('should name the placeholders a text may use, and only those', () => {
      expect([...VISITOR_PLACEHOLDERS]).toEqual([
        'name',
        'site',
        'phone',
        'days',
        'service',
        'help',
      ]);
    });
  });

  describe('getVisitorText', () => {
    let findById: Mock;
    let getSettings: Mock;
    let warn: Mock;

    const project = {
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
      texts: null,
      wizardSteps: null,
      createdAt: new Date('2026-12-10T12:00:00.000Z'),
      updatedAt: new Date('2026-12-10T12:00:00.000Z'),
    };

    const serviceSettings = {
      id: 1,
      texts: null,
      substitutions: null,
      updatedAt: new Date('2026-12-10T12:00:00.000Z'),
    };

    beforeEach(async () => {
      vi.clearAllMocks();

      const projectRepository = await import('../../db/repositories/project.repository.js');
      findById = projectRepository.projectRepository.findById as Mock;

      const serviceSettingsRepository =
        await import('../../db/repositories/service-settings.repository.js');
      getSettings = serviceSettingsRepository.serviceSettingsRepository.get as Mock;

      const { logger } = await import('../../utils/logger.js');
      warn = logger.warn as Mock;

      findById.mockResolvedValue(project);
      getSettings.mockResolvedValue(serviceSettings);
    });

    it('should put the name of the project in place of {site}', async () => {
      await expect(getVisitorText(7, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Магазин')
      );
    });

    it('should let the value of the caller win over the name of the project', async () => {
      await expect(getVisitorText(7, 'welcome', { site: 'Мой сайт' })).resolves.toBe(
        messages.welcome.replace('{site}', 'Мой сайт')
      );
    });

    it('should give the personal chat and the web chat their own welcome of the project', async () => {
      findById.mockResolvedValue({
        ...project,
        texts: { welcome: 'Привет в личке', 'webOnboarding.welcome': 'Привет в виджете' },
      });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe('Привет в личке');
      await expect(getVisitorText(7, 'webOnboarding.welcome')).resolves.toBe('Привет в виджете');
    });

    it('should greet a project without its own texts with the default welcomes', async () => {
      findById.mockResolvedValue({
        ...project,
        id: 8,
        publicKey: 'pk_0123456789abcdef0123456789abcde8',
      });

      await expect(getVisitorText(8, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Магазин')
      );
      await expect(getVisitorText(8, 'webOnboarding.welcome')).resolves.toBe(
        messages.webOnboarding.welcome
      );
    });

    it('should keep the project text that has words besides a dropped placeholder', async () => {
      findById.mockResolvedValue({ ...project, texts: { welcome: 'Привет, {name}!' } });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe('Привет!');
      expect(warn).not.toHaveBeenCalled();
    });

    it('should take the text of the service when the project text is empty after substitution', async () => {
      findById.mockResolvedValue({ ...project, texts: { welcome: '{name}' } });
      getSettings.mockResolvedValue({
        ...serviceSettings,
        texts: { welcome: 'Привет от сервиса' },
      });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe('Привет от сервиса');
      expect(warn).toHaveBeenCalledWith(
        { projectId: 7, key: 'welcome', layer: 'project' },
        'Visitor text is empty after substitution'
      );
    });

    it('should take the text from config/messages.json when the service text is empty after substitution', async () => {
      getSettings.mockResolvedValue({ ...serviceSettings, texts: { welcome: '{name}' } });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Магазин')
      );
      expect(warn).toHaveBeenCalledWith(
        { projectId: 7, key: 'welcome', layer: 'service' },
        'Visitor text is empty after substitution'
      );
    });

    it('should go to the file when the project and the service texts are both empty after substitution', async () => {
      findById.mockResolvedValue({ ...project, texts: { welcome: '{name}' } });
      getSettings.mockResolvedValue({ ...serviceSettings, texts: { welcome: '{phone}' } });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe(
        messages.welcome.replace('{site}', 'Магазин')
      );
      expect(warn.mock.calls.map((call) => call[0].layer)).toEqual(['project', 'service']);
    });

    it('should count a whitespace-only value as no value', async () => {
      findById.mockResolvedValue({ ...project, texts: { welcome: '{name}' } });

      await expect(getVisitorText(7, 'welcome', { name: '   ' })).resolves.toBe(
        messages.welcome.replace('{site}', 'Магазин')
      );
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('should put the own template above the texts of the project and fill its placeholders', async () => {
      findById.mockResolvedValue({
        ...project,
        texts: { 'webOnboarding.welcome': 'Привет от проекта' },
      });

      await expect(
        getVisitorText(7, 'webOnboarding.welcome', {}, 'Здравствуйте! Это {site}.')
      ).resolves.toBe('Здравствуйте! Это Магазин.');
    });

    it('should skip an empty or whitespace-only own template', async () => {
      findById.mockResolvedValue({
        ...project,
        texts: { 'webOnboarding.welcome': 'Привет от проекта' },
      });

      await expect(getVisitorText(7, 'webOnboarding.welcome', {}, '')).resolves.toBe(
        'Привет от проекта'
      );
      await expect(getVisitorText(7, 'webOnboarding.welcome', {}, '  \n ')).resolves.toBe(
        'Привет от проекта'
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('should go to the project text when the own template is empty after substitution', async () => {
      await expect(getVisitorText(7, 'webOnboarding.welcome', {}, '{name}')).resolves.toBe(
        messages.webOnboarding.welcome
      );
      expect(warn).toHaveBeenCalledWith(
        { projectId: 7, key: 'webOnboarding.welcome', layer: 'own' },
        'Visitor text is empty after substitution'
      );
    });

    it('should take the text of the project', async () => {
      findById.mockResolvedValue({ ...project, texts: { welcome: 'Привет от проекта' } });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe('Привет от проекта');
      expect(findById).toHaveBeenCalledWith(7);
    });

    it('should take the text of the service when the project has none', async () => {
      getSettings.mockResolvedValue({
        ...serviceSettings,
        texts: { welcome: 'Привет от сервиса' },
      });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe('Привет от сервиса');
    });

    it('should take the text from config/messages.json when the service texts are not set', async () => {
      await expect(getVisitorText(7, 'ticketCreated')).resolves.toBe(messages.ticketCreated);
    });

    it('should take the text from config/messages.json when the service settings row is missing', async () => {
      getSettings.mockResolvedValue(null);

      await expect(getVisitorText(7, 'ticketCreated')).resolves.toBe(messages.ticketCreated);
    });

    it('should put the values of the caller in place of the placeholders', async () => {
      getSettings.mockResolvedValue({
        ...serviceSettings,
        texts: { 'onboarding.phoneUpdated': 'Обновили: {phone}' },
      });

      await expect(
        getVisitorText(7, 'onboarding.phoneUpdated', { phone: '+79990000000' })
      ).resolves.toBe('Обновили: +79990000000');
    });

    it('should put service and help from the substitutions of the service', async () => {
      getSettings.mockResolvedValue({
        ...serviceSettings,
        texts: { welcome: 'Это поддержка {service}. Напишите {help}.' },
        substitutions: { service: 'Помощь', help: 'в чат' },
      });

      await expect(getVisitorText(7, 'welcome')).resolves.toBe(
        'Это поддержка Помощь. Напишите в чат.'
      );
    });

    it('should let the values of the caller win over the substitutions', async () => {
      findById.mockResolvedValue({
        ...project,
        texts: { welcome: 'Это поддержка {service}. Напишите {help}.' },
      });
      getSettings.mockResolvedValue({
        ...serviceSettings,
        substitutions: { service: 'Помощь', help: 'в чат' },
      });

      await expect(getVisitorText(7, 'welcome', { service: 'Мой сервис' })).resolves.toBe(
        'Это поддержка Мой сервис. Напишите в чат.'
      );
    });

    it.each([[null], [[]], [{ service: 42, help: '   ' }]])(
      'should leave out substitutions given as %j',
      async (substitutions) => {
        getSettings.mockResolvedValue({
          ...serviceSettings,
          texts: { welcome: 'Это поддержка {service}. Напишите {help}.' },
          substitutions,
        });

        await expect(getVisitorText(7, 'welcome')).resolves.toBe('Это поддержка. Напишите.');
      }
    );

    it('should throw when the project is not found', async () => {
      findById.mockResolvedValue(null);

      await expect(getVisitorText(7, 'welcome')).rejects.toThrow('Project #7 not found');
    });
  });
});
