import type { Prisma } from '../generated/prisma/client.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../db/repositories/service-settings.repository.js';
import { hasHiddenChars } from '../utils/hidden-chars.js';
import { logger } from '../utils/logger.js';
import {
  collectTextProblems,
  defaultVisitorText,
  hasLayerText,
  isRecord,
  isVisitorTextKey,
  parseVisitorText,
  resolveVisitorTemplate,
  VISITOR_TEXT_KEYS,
  type BrokenTexts,
  type UnknownPlaceholders,
  type VisitorTextKey,
} from './visitor-texts.service.js';

/**
 * Настройки сервиса: тексты для посетителя по умолчанию для всех проектов и
 * значения двух общих подстановок ({service}, {help}). Слой текстов сервиса
 * лежит между текстами проекта и config/messages.json (visitor-texts.service).
 */

/** Длина значения подстановки — название сервиса или адрес для жалоб */
export const SUBSTITUTION_MAX_LENGTH = 100;

/** Подстановки, значения которых задаёт владелец сервиса */
export const SERVICE_SUBSTITUTIONS = ['service', 'help'] as const;

export type ServiceSubstitution = (typeof SERVICE_SUBSTITUTIONS)[number];

export type ServiceSubstitutions = Record<ServiceSubstitution, string>;

export interface ServiceTextView {
  key: VisitorTextKey;
  /** Текст сервиса, а не изменён — исходный из config/messages.json */
  text: string;
  /** Исходный текст — к нему возвращает пустое поле */
  defaultText: string;
  /** В скольких проектах владелец написал свой текст: туда правка сервиса не дойдёт */
  customProjects: number;
}

export interface ServiceSettingsView {
  substitutions: ServiceSubstitutions;
  texts: ServiceTextView[];
  projectCount: number;
}

export interface ServiceSettingsInput {
  substitutions: ServiceSubstitutions;
  /** Тексты по ключам; ключа нет, пусто или как в файле — исходный текст */
  texts: Partial<Record<VisitorTextKey, string>>;
}

export type ServiceSettingsParse =
  | { status: 'ok'; input: ServiceSettingsInput }
  | { status: 'invalid'; field: string }
  | { status: 'unknown_placeholders'; texts: UnknownPlaceholders }
  | { status: 'broken'; texts: BrokenTexts };

/** Значение подстановки: строка в одну строку без невидимых знаков; null — не годится */
function parseSubstitution(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  return text.length <= SUBSTITUTION_MAX_LENGTH && !hasHiddenChars(text) ? text : null;
}

function parseSubstitutions(value: unknown): ServiceSubstitutions | string {
  if (!isRecord(value)) {
    return 'substitutions';
  }
  const service = parseSubstitution(value.service);
  const help = parseSubstitution(value.help);
  if (service === null) {
    return 'substitutions.service';
  }
  return help === null ? 'substitutions.help' : { service, help };
}

function parseTexts(value: unknown): ServiceSettingsInput['texts'] | string {
  if (!isRecord(value)) {
    return 'texts';
  }
  const texts: ServiceSettingsInput['texts'] = {};
  for (const [key, raw] of Object.entries(value)) {
    const text = parseVisitorText(raw);
    if (!isVisitorTextKey(key) || text === null) {
      return `texts.${key}`;
    }
    texts[key] = text;
  }
  return texts;
}

/** Проблемы текстов: подстановки не из списка отдельно, остальное (скобки, длина) отдельно */
function findProblems(texts: ServiceSettingsInput['texts']): {
  unknown: UnknownPlaceholders;
  broken: BrokenTexts;
} {
  const unknown: UnknownPlaceholders = {};
  const broken: BrokenTexts = {};
  for (const key of VISITOR_TEXT_KEYS) {
    collectTextProblems(key, texts[key] ?? '', unknown, broken);
  }
  return { unknown, broken };
}

/**
 * Тело запроса на сохранение: { substitutions: { service, help }, texts: { <ключ>: <текст> } }.
 * Неизвестный ключ, не строка, длиннее предела, невидимые знаки — invalid с
 * именем поля; подстановка не из списка — unknown_placeholders; незакрытая скобка,
 * текст из одних подстановок, ответ на кнопку длиннее 200 знаков — broken.
 */
export function parseServiceSettings(body: unknown): ServiceSettingsParse {
  if (!isRecord(body)) {
    return { status: 'invalid', field: 'body' };
  }
  const substitutions = parseSubstitutions(body.substitutions);
  if (typeof substitutions === 'string') {
    return { status: 'invalid', field: substitutions };
  }
  const texts = parseTexts(body.texts);
  if (typeof texts === 'string') {
    return { status: 'invalid', field: texts };
  }
  const { unknown, broken } = findProblems(texts);
  if (Object.keys(unknown).length > 0) {
    return { status: 'unknown_placeholders', texts: unknown };
  }
  if (Object.keys(broken).length > 0) {
    return { status: 'broken', texts: broken };
  }
  return { status: 'ok', input: { substitutions, texts } };
}

function substitutionsOf(stored: unknown): ServiceSubstitutions {
  const values = isRecord(stored) ? stored : {};
  const valueOf = (name: ServiceSubstitution) => {
    const value = values[name];
    return typeof value === 'string' ? value : '';
  };
  return { service: valueOf('service'), help: valueOf('help') };
}

/** Тексты сервиса, подстановки и сколько проектов переписали каждый текст у себя */
export async function getServiceSettingsView(): Promise<ServiceSettingsView> {
  const [settings, projects] = await Promise.all([
    serviceSettingsRepository.get(),
    projectRepository.findAllTexts(),
  ]);
  const serviceTexts = settings?.texts;
  const texts = VISITOR_TEXT_KEYS.map((key) => ({
    key,
    text: resolveVisitorTemplate(key, { projectTexts: null, serviceTexts }),
    defaultText: defaultVisitorText(key),
    customProjects: projects.filter((project) => hasLayerText(project.texts, key)).length,
  }));
  return {
    substitutions: substitutionsOf(settings?.substitutions),
    texts,
    projectCount: projects.length,
  };
}

/** Хранятся только изменённые тексты: пустой и совпавший с файлом — исходный */
function changedTexts(texts: ServiceSettingsInput['texts']): Prisma.InputJsonObject {
  const changed: Record<string, string> = {};
  for (const key of VISITOR_TEXT_KEYS) {
    const text = texts[key];
    if (text !== undefined && text !== '' && text !== defaultVisitorText(key)) {
      changed[key] = text;
    }
  }
  return changed;
}

/** Пустая подстановка не хранится: в тексте она уйдёт целиком */
function filledSubstitutions(substitutions: ServiceSubstitutions): Prisma.InputJsonObject {
  return Object.fromEntries(Object.entries(substitutions).filter(([, value]) => value !== ''));
}

/**
 * Сохранить тексты и подстановки сервиса целиком и вернуть новый вид экрана.
 * Правка сразу действует во всех проектах без своего текста по тому же ключу.
 */
export async function saveServiceSettings(
  accountId: number,
  input: ServiceSettingsInput
): Promise<ServiceSettingsView> {
  const texts = changedTexts(input.texts);
  await serviceSettingsRepository.save({
    texts,
    substitutions: filledSubstitutions(input.substitutions),
  });
  logger.info({ accountId, changedTexts: Object.keys(texts) }, 'Service settings saved');
  return getServiceSettingsView();
}
