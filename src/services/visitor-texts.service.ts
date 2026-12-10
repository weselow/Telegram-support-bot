import { messages } from '../config/messages.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../db/repositories/service-settings.repository.js';

/**
 * Ключи текстов для посетителя — точечные пути в config/messages.json. Владелец
 * проекта может менять только эти тексты; остальные (сотрудникам, надписи на
 * кнопках) всегда берутся из файла.
 */
export const VISITOR_TEXT_KEYS = [
  'welcome',
  'onboarding.ticketCreated',
  'onboarding.askPhoneNew',
  'onboarding.askPhoneExisting',
  'onboarding.askPhoneChange',
  'onboarding.phoneSaved',
  'onboarding.phoneSkipped',
  'onboarding.phoneConfirmed',
  'onboarding.phoneUpdated',
  'webOnboarding.welcome',
  'webOnboarding.ticketCreated',
  'webOnboarding.askPhone',
  'webToTelegram.welcome',
  'webToTelegram.askPhone',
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
] as const;

export type VisitorTextKey = (typeof VISITOR_TEXT_KEYS)[number];

/**
 * Подстановки, допустимые в текстах для посетителя. name, site, phone и days
 * передаёт вызывающий код, service и help приходят из service_settings.substitutions.
 */
export const VISITOR_PLACEHOLDERS = ['name', 'site', 'phone', 'days', 'service', 'help'] as const;

export type VisitorPlaceholder = (typeof VISITOR_PLACEHOLDERS)[number];

/** Значения подстановок; без значения подстановка уходит из текста целиком */
export type VisitorTextVars = Partial<Record<VisitorPlaceholder, string | number>>;

/** Тексты проекта и сервиса: плоские объекты вида { "<точечный ключ>": "<текст>" } */
export interface VisitorTextLayers {
  projectTexts: unknown;
  serviceTexts: unknown;
}

/** Подстановка — всё, что стоит в фигурных скобках без вложенных скобок; имя — внутри */
const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g;

/** Те же имена списком строк: искать в них можно любую строку, не только известное имя */
const PLACEHOLDER_NAMES: readonly string[] = VISITOR_PLACEHOLDERS;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlaceholder(name: string): name is VisitorPlaceholder {
  return PLACEHOLDER_NAMES.includes(name);
}

/** Текст из JSON: не строка или строка из одних пробелов считается отсутствующим */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Текст слоя по ключу; слоя нет или текст в нём не задан — undefined */
function layerText(texts: unknown, key: string): string | undefined {
  return isRecord(texts) ? textOf(texts[key]) : undefined;
}

function fileText(key: VisitorTextKey): string {
  const text = key
    .split('.')
    .reduce<unknown>((node, part) => (isRecord(node) ? node[part] : undefined), messages);
  if (typeof text !== 'string') {
    throw new Error(`No text for key "${key}" in config/messages.json`);
  }
  return text;
}

/** Значение подстановки; неизвестной подстановке и подстановке без значения — пусто */
function placeholderValue(name: string, vars: VisitorTextVars): string {
  if (!isPlaceholder(name)) {
    return '';
  }
  const value = vars[name];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * Шаблон текста по ключу: текст проекта → текст сервиса → config/messages.json.
 * Возвращает текст с подстановками на местах; подставляет значения renderVisitorText.
 */
export function resolveVisitorTemplate(key: VisitorTextKey, layers: VisitorTextLayers): string {
  return (
    layerText(layers.projectTexts, key) ?? layerText(layers.serviceTexts, key) ?? fileText(key)
  );
}

/**
 * Неизвестные подстановки в тексте: имена в фигурных скобках, которых нет в
 * VISITOR_PLACEHOLDERS. Пустой список — текст годен.
 */
export function validateVisitorTemplate(text: string): string[] {
  const names = Array.from(text.matchAll(PLACEHOLDER_PATTERN), (match) => match[0].slice(1, -1));
  return [...new Set(names.filter((name) => !isPlaceholder(name)))];
}

/**
 * Текст для отправки: подстановки заменены значениями. Подстановка без значения
 * (и такая, которой нет в VISITOR_PLACEHOLDERS) уходит целиком — посетитель не
 * должен увидеть «{name}».
 *
 * После ушедшей подстановки остаётся то, что вело к ней: лишние пробелы и знак,
 * который её вводил. Это выравнивается во всём тексте: после замены уже не узнать,
 * что появилось «из-за подстановки», а написанное владельцем вручную эти правила
 * почти не задевают:
 * - двойные пробелы после слова схлопываются в один (отступы в начале строк
 *   остаются); пробел перед запятой, точкой, вопросом и восклицанием и перед
 *   переводом строки уходит. Сами переводы строк не трогаются: абзацы в текстах
 *   сделаны пустой строкой;
 * - запятая, двоеточие и точка с запятой уходят, если сразу за ними идёт запятая,
 *   точка, вопрос или восклицание или они стоят в начале текста: «Здравствуйте, !»
 *   → «Здравствуйте!», «, спасибо» → «спасибо». В конце текста знак остаётся
 *   («Обновили:»): иначе ушёл бы и заголовок вроде «Выберите пункт:».
 *   Двоеточие и точка с запятой в правый список не входят: так смайлы «:)» и «;)»
 *   остаются как написаны;
 * - пробелы по краям текста уходят.
 */
export function renderVisitorText(template: string, vars: VisitorTextVars = {}): string {
  return template
    .replace(PLACEHOLDER_PATTERN, (_match, name: string) => placeholderValue(name, vars))
    .replace(/([^\s]) {2,}/g, '$1 ')
    .replace(/ (?=[,.!?]|\n)/g, '')
    .replace(/^[,;:] +|[,;:] *(?=[,.!?])/g, '')
    .trim();
}

/** service и help из настроек сервиса; не строка или пусто — подстановки нет */
function serviceVars(substitutions: unknown): VisitorTextVars {
  if (!isRecord(substitutions)) {
    return {};
  }
  const service = textOf(substitutions.service);
  const help = textOf(substitutions.help);
  return {
    ...(service !== undefined && { service }),
    ...(help !== undefined && { help }),
  };
}

/**
 * Готовый текст для посетителя по ключу: тексты проекта и сервиса берутся из
 * базы, service и help — из настроек сервиса. Значения вызывающего главнее.
 * Проект не найден — исключение: это ошибка кода, а не посетителя.
 */
export async function getVisitorText(
  projectId: number,
  key: VisitorTextKey,
  vars: VisitorTextVars = {}
): Promise<string> {
  const [project, settings] = await Promise.all([
    projectRepository.findById(projectId),
    serviceSettingsRepository.get(),
  ]);
  if (project === null) {
    throw new Error(`Project #${String(projectId)} not found: visitor text "${key}"`);
  }
  const template = resolveVisitorTemplate(key, {
    projectTexts: project.texts,
    serviceTexts: settings?.texts,
  });
  return renderVisitorText(template, { ...serviceVars(settings?.substitutions), ...vars });
}
