import { readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import type { Project } from '../generated/prisma/client.js';

/**
 * Ошибку в имени зоны надо поймать до форматирования: Intl на неизвестном имени
 * бросает исключение только в момент вывода времени, а это уже середина
 * создания тикета или показа истории.
 */
export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const settingsSchema = z.object({
  sla: z.object({
    firstReminderMinutes: z.number().positive(),
    secondReminderMinutes: z.number().positive(),
    escalationMinutes: z.number().positive(),
  }),
  autoclose: z.object({
    days: z.number().positive(),
  }),
  // Зона (имя из базы IANA), в которой время печатается сотрудникам проекта
  timezone: z
    .string()
    .min(1)
    .refine(isValidTimeZone, 'timezone must be an IANA time zone name, e.g. Europe/Saratov'),
});

export type Settings = z.infer<typeof settingsSchema>;

function loadSettings(): Settings {
  const configPath = join(process.cwd(), 'config', 'settings.json');

  let rawData: string;
  try {
    rawData = readFileSync(configPath, 'utf-8');
  } catch (error) {
    throw new Error(`Cannot read settings.json: ${configPath}`, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch (error) {
    throw new Error('Invalid JSON in settings.json', { cause: error });
  }

  const result = settingsSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Settings validation failed: ${result.error.toString()}`);
  }

  return result.data;
}

/**
 * Значения по умолчанию из config/settings.json — для проекта, у которого своего
 * значения нет. Напрямую их читает только сборка настроек проекта; всё остальное
 * берёт настройки проекта через getProjectSettings (services/project-settings.service.ts).
 */
export const defaultSettings = loadSettings();

/** Поля проекта, которые переопределяют значения по умолчанию; null — не переопределено */
export type ProjectSettingsFields = Pick<
  Project,
  | 'timezone'
  | 'slaFirstReminderMinutes'
  | 'slaSecondReminderMinutes'
  | 'slaEscalationMinutes'
  | 'autocloseDays'
>;

/**
 * Настройки проекта: своё значение, а где его нет — значение по умолчанию.
 * Неверное имя часового пояса в проекте не пропускается к форматированию — берётся
 * зона по умолчанию.
 */
export function resolveProjectSettings(
  project: ProjectSettingsFields,
  defaults: Settings = defaultSettings
): Settings {
  const timezone =
    project.timezone !== null && isValidTimeZone(project.timezone)
      ? project.timezone
      : defaults.timezone;

  return {
    sla: {
      firstReminderMinutes: project.slaFirstReminderMinutes ?? defaults.sla.firstReminderMinutes,
      secondReminderMinutes: project.slaSecondReminderMinutes ?? defaults.sla.secondReminderMinutes,
      escalationMinutes: project.slaEscalationMinutes ?? defaults.sla.escalationMinutes,
    },
    autoclose: { days: project.autocloseDays ?? defaults.autoclose.days },
    timezone,
  };
}

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;

/** Задержки трёх напоминаний SLA в миллисекундах */
export function slaDelays(settings: Settings): {
  firstMs: number;
  secondMs: number;
  escalationMs: number;
} {
  return {
    firstMs: settings.sla.firstReminderMinutes * MS_PER_MINUTE,
    secondMs: settings.sla.secondReminderMinutes * MS_PER_MINUTE,
    escalationMs: settings.sla.escalationMinutes * MS_PER_MINUTE,
  };
}

/** Задержка автозакрытия в миллисекундах */
export function autocloseDelayMs(settings: Settings): number {
  return settings.autoclose.days * MS_PER_DAY;
}
