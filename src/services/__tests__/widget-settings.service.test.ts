import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({
  projectRepository: { findById: vi.fn(), updateWidgetSettings: vi.fn() },
}));
vi.mock('../bot-info.service.js', () => ({
  getBotInfo: vi.fn(),
  botAvatarUrl: (key?: string) => (key ? `/api/chat/bot-avatar?key=${key}` : '/api/chat/bot-avatar'),
}));

import {
  DEFAULT_WIDGET_SETTINGS,
  getPublicWidgetSettings,
  getWidgetGreeting,
  parseWidgetSettings,
  readWidgetSettings,
} from '../widget-settings.service.js';
import { projectRepository } from '../../db/repositories/project.repository.js';
import { getBotInfo } from '../bot-info.service.js';

const CUSTOM = {
  useBotIdentity: false,
  operatorName: 'Анна',
  color: '#0f766e',
  position: 'left',
  variant: 'modal',
  greeting: 'Здравствуйте!\nЯ Анна.',
  sound: false,
  notifications: false,
  autoOpen: true,
};

describe('widget-settings.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getBotInfo).mockImplementation((_projectId, key) =>
      Promise.resolve({
        name: 'Поддержка',
        username: 'bot',
        avatarUrl: key ? `/api/chat/bot-avatar?key=${key}` : '/api/chat/bot-avatar',
      })
    );
  });

  describe('parseWidgetSettings', () => {
    it('should accept complete valid settings', () => {
      expect(parseWidgetSettings(CUSTOM)).toEqual(CUSTOM);
    });

    it('should trim texts and lower the color case', () => {
      expect(
        parseWidgetSettings({ ...CUSTOM, operatorName: ' Анна ', color: ' #0F766E ' })
      ).toEqual(CUSTOM);
    });

    it.each([
      ['a missing field', { ...CUSTOM, sound: undefined }],
      ['a color that is not #rrggbb', { ...CUSTOM, color: '#fff' }],
      ['an unknown position', { ...CUSTOM, position: 'top' }],
      ['an unknown variant', { ...CUSTOM, variant: 'popup' }],
      ['a name longer than 40', { ...CUSTOM, operatorName: 'я'.repeat(41) }],
      ['a name with a line break', { ...CUSTOM, operatorName: 'Ан\nна' }],
      ['an empty own name', { ...CUSTOM, operatorName: '  ' }],
      ['a greeting longer than 500', { ...CUSTOM, greeting: 'я'.repeat(501) }],
      ['a string instead of a flag', { ...CUSTOM, autoOpen: 'true' }],
    ])('should refuse %s', (_name, body) => {
      expect(parseWidgetSettings(body)).toBeNull();
    });

    it('should refuse a body that is not an object', () => {
      expect(parseWidgetSettings(null)).toBeNull();
      expect(parseWidgetSettings([CUSTOM])).toBeNull();
    });

    it('should accept an empty name when the name is taken from the bot', () => {
      const settings = { ...CUSTOM, useBotIdentity: true, operatorName: '' };

      expect(parseWidgetSettings(settings)).toEqual(settings);
    });
  });

  describe('readWidgetSettings', () => {
    it('should give defaults for a project without settings', () => {
      expect(readWidgetSettings(null)).toEqual(DEFAULT_WIDGET_SETTINGS);
    });

    it('should keep valid stored fields and replace broken ones with defaults', () => {
      expect(readWidgetSettings({ color: '#123456', position: 'middle', sound: 'no' })).toEqual({
        ...DEFAULT_WIDGET_SETTINGS,
        color: '#123456',
      });
    });
  });

  describe('getPublicWidgetSettings', () => {
    it('should give defaults with the bot name and avatar for a project without settings', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({ widgetSettings: null } as never);

      const settings = await getPublicWidgetSettings(1);

      expect(settings).toEqual({
        operatorName: 'Поддержка',
        avatarUrl: '/api/chat/bot-avatar',
        color: '#0066cc',
        position: 'right',
        variant: 'auto',
        sound: true,
        notifications: true,
        autoOpen: false,
      });
    });

    it('should give the own name without an avatar when the bot identity is off', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({ widgetSettings: CUSTOM } as never);

      const settings = await getPublicWidgetSettings(2, 'pk_key');

      expect(settings.operatorName).toBe('Анна');
      expect(settings.avatarUrl).toBeNull();
      expect(settings.color).toBe('#0f766e');
      expect(settings).not.toHaveProperty('greeting');
      expect(getBotInfo).not.toHaveBeenCalled();
    });

    it('should take the bot avatar of the project key when the bot identity is on', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({
        widgetSettings: { ...CUSTOM, useBotIdentity: true },
      } as never);

      const settings = await getPublicWidgetSettings(2, 'pk_key');

      expect(getBotInfo).toHaveBeenCalledWith(2, 'pk_key');
      expect(settings.operatorName).toBe('Поддержка');
      expect(settings.avatarUrl).toBe('/api/chat/bot-avatar?key=pk_key');
    });
  });

  describe('getWidgetGreeting', () => {
    it('should give the greeting saved in the widget settings', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({ widgetSettings: CUSTOM } as never);

      expect(await getWidgetGreeting(2)).toBe('Здравствуйте!\nЯ Анна.');
      expect(projectRepository.findById).toHaveBeenCalledWith(2);
    });

    it('should give an empty greeting when nothing is saved', async () => {
      vi.mocked(projectRepository.findById).mockResolvedValue({ widgetSettings: null } as never);

      expect(await getWidgetGreeting(1)).toBe('');
    });
  });
});
