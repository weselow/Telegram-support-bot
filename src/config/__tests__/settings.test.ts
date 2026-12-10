import { describe, it, expect } from 'vitest';
import {
  defaultSettings,
  isValidTimeZone,
  resolveProjectSettings,
  slaDelays,
  autocloseDelayMs,
  type Settings,
} from '../settings.js';

const NO_OWN_VALUES = {
  timezone: null,
  slaFirstReminderMinutes: null,
  slaSecondReminderMinutes: null,
  slaEscalationMinutes: null,
  autocloseDays: null,
};

describe('settings', () => {
  describe('defaultSettings', () => {
    it('should hold the terms and the time zone of config/settings.json', () => {
      expect(defaultSettings).toEqual({
        sla: { firstReminderMinutes: 10, secondReminderMinutes: 30, escalationMinutes: 120 },
        autoclose: { days: 7 },
        timezone: 'Europe/Saratov',
      });
    });
  });

  describe('isValidTimeZone', () => {
    it('should accept an IANA name and refuse any other text', () => {
      expect(isValidTimeZone('Europe/Moscow')).toBe(true);
      expect(isValidTimeZone('Mars/Olympus')).toBe(false);
      expect(isValidTimeZone('')).toBe(false);
    });
  });

  describe('resolveProjectSettings', () => {
    it('should return the defaults for a project with no own values', () => {
      expect(resolveProjectSettings(NO_OWN_VALUES)).toEqual(defaultSettings);
    });

    it('should take every own value of the project', () => {
      const resolved = resolveProjectSettings({
        timezone: 'Europe/Moscow',
        slaFirstReminderMinutes: 5,
        slaSecondReminderMinutes: 15,
        slaEscalationMinutes: 60,
        autocloseDays: 3,
      });

      expect(resolved).toEqual({
        sla: { firstReminderMinutes: 5, secondReminderMinutes: 15, escalationMinutes: 60 },
        autoclose: { days: 3 },
        timezone: 'Europe/Moscow',
      });
    });

    it('should fill only the missing values from the defaults', () => {
      const resolved = resolveProjectSettings({ ...NO_OWN_VALUES, slaSecondReminderMinutes: 45 });

      expect(resolved.sla).toEqual({
        firstReminderMinutes: defaultSettings.sla.firstReminderMinutes,
        secondReminderMinutes: 45,
        escalationMinutes: defaultSettings.sla.escalationMinutes,
      });
      expect(resolved.autoclose).toEqual(defaultSettings.autoclose);
    });

    it('should use the defaults given by the caller', () => {
      const defaults: Settings = {
        sla: { firstReminderMinutes: 1, secondReminderMinutes: 2, escalationMinutes: 3 },
        autoclose: { days: 4 },
        timezone: 'UTC',
      };

      expect(resolveProjectSettings(NO_OWN_VALUES, defaults)).toEqual(defaults);
    });

    it('should fall back to the default time zone when the project holds an unknown one', () => {
      const resolved = resolveProjectSettings({ ...NO_OWN_VALUES, timezone: 'Mars/Olympus' });

      expect(resolved.timezone).toBe(defaultSettings.timezone);
    });
  });

  describe('slaDelays', () => {
    it('should turn the minutes of the three reminders into milliseconds', () => {
      const settings = resolveProjectSettings({
        ...NO_OWN_VALUES,
        slaFirstReminderMinutes: 5,
        slaSecondReminderMinutes: 15,
        slaEscalationMinutes: 60,
      });

      expect(slaDelays(settings)).toEqual({
        firstMs: 300000,
        secondMs: 900000,
        escalationMs: 3600000,
      });
    });
  });

  describe('autocloseDelayMs', () => {
    it('should turn the days into milliseconds', () => {
      expect(autocloseDelayMs(defaultSettings)).toBe(7 * 24 * 60 * 60 * 1000);
    });
  });
});
