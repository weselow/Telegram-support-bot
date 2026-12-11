import { config } from 'dotenv';
import { z } from 'zod';
import { decodeEncryptionKey } from '../utils/encryption-key.js';

config();

/**
 * Ошибку в имени зоны надо поймать при запуске: Intl на неизвестном имени
 * бросает исключение только в момент форматирования, а это уже середина
 * создания тикета — сломался бы сам тикет, а не настройка.
 */
function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const TELEGRAM_ID_PATTERN = /^\d+$/;

/** Список Telegram-номеров через запятую; пробелы вокруг номеров допустимы */
function splitTelegramIds(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

const envFields = z.object({
  BOT_TOKEN: z.string().min(1, 'BOT_TOKEN is required'),
  BOT_USERNAME: z.string().min(1, 'BOT_USERNAME is required'),
  SUPPORT_GROUP_ID: z.string().min(1, 'SUPPORT_GROUP_ID is required'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  SENTRY_DSN: z.string().optional(),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // Зона, в которой время печатается сотрудникам поддержки (карточка тикета,
  // история). Сервер работает в UTC, поэтому без неё время не совпадало бы с
  // часами на телефоне. Значение — имя зоны из базы IANA.
  DISPLAY_TIMEZONE: z
    .string()
    .min(1)
    .refine(isValidTimeZone, 'DISPLAY_TIMEZONE must be an IANA time zone name, e.g. Europe/Saratov')
    .default('Europe/Saratov'),

  // Хеш коммита, из которого собран образ. Приезжает build-аргументом при сборке
  // (см. Dockerfile и .github/workflows/deploy.yml) и отдаётся в ответе /health,
  // чтобы выкатка дожидалась именно новой версии. При запуске из исходников
  // переменной нет, а при сборке без аргумента она пустая — в обоих случаях 'dev'.
  APP_COMMIT: z.string().min(1).catch('dev'),

  // Website integration
  HTTP_PORT: z.string().default('3000'),
  // Сколько прокси стоит перед приложением и дописывает адрес клиента в
  // X-Forwarded-For. Адрес клиента берётся на столько звеньев от конца
  // заголовка: всё левее прислал сам клиент и подделать мог. На боевом сервере
  // перед приложением один Traefik Coolify; 0 — заголовок не читается вовсе.
  // Пустая переменная — как незаданная: иначе z.coerce превратит '' в 0.
  TRUST_PROXY_HOPS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(1)
  ),
  SUPPORT_DOMAIN: z.string().optional(),
  // Адрес, с которого сайты грузят виджет (например, widget.example.com). Код
  // вставки с этим адресом остаётся на чужих сайтах навсегда, поэтому адрес
  // виджета отдельный от SUPPORT_DOMAIN. Не задан — берётся SUPPORT_DOMAIN.
  // Пустая переменная — как незаданная: иначе в коде вставки вышел бы адрес
  // без домена (https:///chat-widget/chat-widget.js).
  WIDGET_DOMAIN: z.preprocess((value) => (value === '' ? undefined : value), z.string().optional()),

  // Как приходят обновления ботов. webhook — Telegram сам присылает их на
  // https://SUPPORT_DOMAIN/telegram/webhook/<номер связки>, поэтому без
  // SUPPORT_DOMAIN запуск останавливается. polling — приложение само опрашивает
  // Telegram: только для локальной разработки и только с одним ботом в базе.
  BOT_UPDATES_MODE: z.enum(['webhook', 'polling']).default('webhook'),
  // Домены сайтов, на которых стоит виджет, через запятую (кроме SUPPORT_DOMAIN)
  ALLOWED_ORIGINS: z.string().optional(),
  DADATA_API_KEY: z.string().optional(),

  // Ключ, которым шифруются токены ботов проектов в базе (AES-256-GCM).
  // 32 случайных байта в base64: openssl rand -base64 32. Потеря ключа —
  // потеря всех сохранённых токенов, смена ключа требует перешифровки.
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => decodeEncryptionKey(value) !== null,
      'TOKEN_ENCRYPTION_KEY must be 32 bytes encoded in base64'
    ),

  // Служебный бот сервиса: вход владельцев в админку и их уведомления
  SERVICE_BOT_TOKEN: z.string().min(1, 'SERVICE_BOT_TOKEN is required'),
  SERVICE_BOT_USERNAME: z.string().min(1, 'SERVICE_BOT_USERNAME is required'),

  // Telegram-номера владельцев сервиса через запятую: 123456789,987654321
  SERVICE_OWNER_TG_IDS: z
    .string()
    .refine((value) => {
      const ids = splitTelegramIds(value);
      return ids.length > 0 && ids.every((id) => TELEGRAM_ID_PATTERN.test(id));
    }, 'SERVICE_OWNER_TG_IDS must be a comma separated list of Telegram user ids')
    .transform((value) => splitTelegramIds(value).map((id) => BigInt(id))),
});

export const envSchema = envFields.superRefine((value, ctx) => {
  if (value.BOT_UPDATES_MODE === 'webhook' && !value.SUPPORT_DOMAIN) {
    ctx.addIssue({
      code: 'custom',
      path: ['SUPPORT_DOMAIN'],
      message: 'SUPPORT_DOMAIN is required when BOT_UPDATES_MODE is webhook',
    });
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:');
  console.error(JSON.stringify(parsed.error.issues, null, 2));
  process.exit(1);
}

export const env = parsed.data;
