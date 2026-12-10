import type { ServiceSettings } from '../../generated/prisma/client.js';
import { prisma } from '../client.js';

/** Настройки сервиса — ровно одна строка: правило базы service_settings_single_row */
const SINGLE_ROW_ID = 1;

/**
 * Настройки сервиса целиком. Строку создаёт миграция; null — строки нет.
 */
export const serviceSettingsRepository = {
  async get(): Promise<ServiceSettings | null> {
    return prisma.serviceSettings.findUnique({ where: { id: SINGLE_ROW_ID } });
  },
};
