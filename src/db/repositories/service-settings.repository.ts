import type { Prisma, ServiceSettings } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Настройки сервиса — ровно одна строка: правило базы service_settings_single_row */
const SINGLE_ROW_ID = 1;

/** Что сохраняет экран «Настройки сервиса»: тексты и подстановки целиком */
export interface SaveServiceSettingsData {
  texts: Prisma.InputJsonObject;
  substitutions: Prisma.InputJsonObject;
}

/**
 * Настройки сервиса целиком. Строку создаёт миграция; null — строки нет.
 */
export const serviceSettingsRepository = {
  async get(): Promise<ServiceSettings | null> {
    return prisma.serviceSettings.findUnique({ where: { id: SINGLE_ROW_ID } });
  },

  /** Заменить тексты и подстановки; строки нет — создать её */
  async save(data: SaveServiceSettingsData): Promise<ServiceSettings> {
    return prisma.serviceSettings.upsert({
      where: { id: SINGLE_ROW_ID },
      update: data,
      create: { id: SINGLE_ROW_ID, ...data },
    });
  },
};
