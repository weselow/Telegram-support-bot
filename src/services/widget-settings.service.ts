/**
 * Вид виджета проекта: имя и картинка оператора, цвет, положение кнопки, вид
 * окна, приветствие, звук, уведомления, автооткрытие. Хранится в
 * projects.widget_settings (JSON); не заданное или испорченное поле — значение
 * по умолчанию, поэтому сайт со старой строкой вставки выглядит как раньше.
 *
 * Что главнее: настройки страницы сайта, заданные явно (data-атрибуты, параметры
 * адреса скрипта, window.DellShopChatConfig), перекрывают настройки сервера;
 * остальное берётся с сервера. Сливает их сам виджет (chat-widget/src/utils/server-settings.ts).
 */

import type { Project } from '../generated/prisma/client.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { logger } from '../utils/logger.js';
import { botAvatarUrl, getBotInfo } from './bot-info.service.js';
import { getVisitorText } from './visitor-texts.service.js';

export const OPERATOR_NAME_MAX_LENGTH = 40;
export const GREETING_MAX_LENGTH = 500;

const WIDGET_POSITIONS = ['right', 'left'] as const;
const WIDGET_VARIANTS = ['auto', 'modal', 'drawer'] as const;

/** Цвет шапки и кнопки: #rrggbb, строчными */
const COLOR_PATTERN = /^#[0-9a-f]{6}$/;
/** Управляющие знаки; в приветствии перевод строки разрешён отдельно */
// eslint-disable-next-line no-control-regex -- ищем именно управляющие знаки
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex -- ищем именно управляющие знаки
const CONTROL_CHARS_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

// type, а не interface: Prisma пишет в JSON-столбец только типы без объявленной формы
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type WidgetSettings = {
  /** true — имя и картинка оператора берутся у бота проекта */
  useBotIdentity: boolean;
  /** Своё имя оператора; действует при useBotIdentity = false */
  operatorName: string;
  color: string;
  position: (typeof WIDGET_POSITIONS)[number];
  variant: (typeof WIDGET_VARIANTS)[number];
  /** Первое сообщение в чате до сообщения посетителя; пусто — стандартное приветствие проекта */
  greeting: string;
  sound: boolean;
  notifications: boolean;
  autoOpen: boolean;
};

/**
 * Что получает виджет на сайте: имя и картинка уже выбраны между ботом и своими.
 * Приветствия здесь нет: его шлёт сервер первым сообщением чата (getWidgetGreeting).
 */
export type PublicWidgetSettings = Omit<WidgetSettings, 'useBotIdentity' | 'greeting'> & {
  /** Адрес картинки оператора (относительный, от сервера); null — первая буква имени */
  avatarUrl: string | null;
};

/** Ответ кабинету: настройки и то, что подставится при пустых полях, — для образца */
export interface WidgetSettingsView {
  settings: WidgetSettings;
  bot: { name: string; avatarUrl: string };
  /** Стандартное приветствие проекта (webOnboarding.welcome) — уходит посетителю при пустом greeting */
  defaultGreeting: string;
}

/**
 * По умолчанию — как выглядел виджет до настроек: стандартный синий
 * (--chat-primary в chat-widget/src/styles/base.css), справа, со стандартным
 * приветствием проекта.
 */
export const DEFAULT_WIDGET_SETTINGS: WidgetSettings = {
  useBotIdentity: true,
  operatorName: '',
  color: '#0066cc',
  position: 'right',
  variant: 'auto',
  greeting: '',
  sound: true,
  notifications: true,
  autoOpen: false,
};

const SETTING_KEYS = Object.keys(DEFAULT_WIDGET_SETTINGS) as (keyof WidgetSettings)[];

type Check = (value: unknown) => boolean;

const isBoolean: Check = (value) => typeof value === 'boolean';

function isOneOf(list: readonly string[]): Check {
  return (value) => typeof value === 'string' && list.includes(value);
}

function isText(maxLength: number, forbidden: RegExp): Check {
  return (value) =>
    typeof value === 'string' && value.length <= maxLength && !forbidden.test(value);
}

const FIELD_CHECKS: Record<keyof WidgetSettings, Check> = {
  useBotIdentity: isBoolean,
  operatorName: isText(OPERATOR_NAME_MAX_LENGTH, CONTROL_CHARS),
  color: (value) => typeof value === 'string' && COLOR_PATTERN.test(value),
  position: isOneOf(WIDGET_POSITIONS),
  variant: isOneOf(WIDGET_VARIANTS),
  greeting: isText(GREETING_MAX_LENGTH, CONTROL_CHARS_EXCEPT_NEWLINE),
  sound: isBoolean,
  notifications: isBoolean,
  autoOpen: isBoolean,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Строки — без пробелов по краям, цвет — строчными; прочее как есть */
function normalized(key: keyof WidgetSettings, value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  return key === 'color' ? value.trim().toLowerCase() : value.trim();
}

/**
 * Настройки из тела запроса кабинета. Нужны все поля, каждое верное; своё имя
 * обязательно, когда имя не берётся у бота. null — тело не годится.
 */
export function parseWidgetSettings(body: unknown): WidgetSettings | null {
  if (!isRecord(body)) {
    return null;
  }
  const entries = SETTING_KEYS.map((key) => [key, normalized(key, body[key])] as const);
  if (!entries.every(([key, value]) => FIELD_CHECKS[key](value))) {
    return null;
  }
  const settings = Object.fromEntries(entries) as WidgetSettings;
  return settings.useBotIdentity || settings.operatorName !== '' ? settings : null;
}

/** Сохранённые настройки проекта; поле, которого нет или оно испорчено, — по умолчанию */
export function readWidgetSettings(stored: unknown): WidgetSettings {
  const source = isRecord(stored) ? stored : {};
  const entries = SETTING_KEYS.map((key) => {
    const value = source[key];
    return [key, FIELD_CHECKS[key](value) ? value : DEFAULT_WIDGET_SETTINGS[key]] as const;
  });
  return Object.fromEntries(entries) as WidgetSettings;
}

/** Настройки проекта для кабинета, имя с картинкой бота и стандартное приветствие для образца */
export async function getWidgetSettingsView(project: Project): Promise<WidgetSettingsView> {
  const [bot, defaultGreeting] = await Promise.all([
    getBotInfo(project.id),
    getVisitorText(project.id, 'webOnboarding.welcome'),
  ]);
  return {
    settings: readWidgetSettings(project.widgetSettings),
    bot: { name: bot.name, avatarUrl: botAvatarUrl(project.publicKey) },
    defaultGreeting,
  };
}

/** Записать настройки проекта; на сайте они видны со следующей загрузки страницы */
export async function saveWidgetSettings(
  projectId: number,
  settings: WidgetSettings
): Promise<WidgetSettings> {
  await projectRepository.updateWidgetSettings(projectId, settings);
  logger.info({ projectId, settings }, 'Widget settings saved');
  return settings;
}

/**
 * Настройки для виджета на сайте. Проект читается из базы на каждый запрос:
 * сохранённое в кабинете видно с первой же загрузки страницы.
 *
 * @param publicKey - ключ проекта из запроса виджета, уже проверенный; нет — старая строка вставки
 */
export async function getPublicWidgetSettings(
  projectId: number,
  publicKey?: string
): Promise<PublicWidgetSettings> {
  const project = await projectRepository.findById(projectId);
  const stored = readWidgetSettings(project?.widgetSettings);
  const settings = {
    operatorName: stored.operatorName,
    color: stored.color,
    position: stored.position,
    variant: stored.variant,
    sound: stored.sound,
    notifications: stored.notifications,
    autoOpen: stored.autoOpen,
  };
  if (!stored.useBotIdentity && settings.operatorName !== '') {
    return { ...settings, avatarUrl: null };
  }
  const bot = await getBotInfo(projectId, publicKey);
  return { ...settings, operatorName: bot.name, avatarUrl: bot.avatarUrl };
}

/**
 * Приветствие чата на сайте из настроек виджета; пусто — не задано, тогда сервер
 * шлёт текст webOnboarding.welcome. Приветствие у чата одно: его шлёт сервер
 * первым сообщением и пишет в историю, сам виджет своего не рисует.
 */
export async function getWidgetGreeting(projectId: number): Promise<string> {
  const project = await projectRepository.findById(projectId);
  return readWidgetSettings(project?.widgetSettings).greeting;
}
