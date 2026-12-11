import { messages } from '../config/messages.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../db/repositories/service-settings.repository.js';
import { hasHiddenChars } from '../utils/hidden-chars.js';
import { logger } from '../utils/logger.js';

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
] as const;

export type VisitorTextKey = (typeof VISITOR_TEXT_KEYS)[number];

/**
 * Подстановки, допустимые в текстах для посетителя. site — название проекта,
 * service и help приходят из service_settings.substitutions, name, phone и days
 * передаёт вызывающий код.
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

/** Ключи ответов на кнопки в личке: посетитель видит их всплывающей подсказкой */
const CALLBACK_ANSWER_KEY_PREFIX = 'callbacks.';

/** Предел ответа на кнопку: столько знаков Telegram показывает в подсказке, остальное обрезает */
export const CALLBACK_ANSWER_MAX_LENGTH = 200;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlaceholder(name: string): name is VisitorPlaceholder {
  return PLACEHOLDER_NAMES.includes(name);
}

/** Текст из JSON: не строка или строка из одних пробелов считается отсутствующим */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Ключ — один из VISITOR_TEXT_KEYS */
export function isVisitorTextKey(key: string): key is VisitorTextKey {
  return (VISITOR_TEXT_KEYS as readonly string[]).includes(key);
}

/**
 * В слое (тексты проекта или сервиса) свой текст по ключу. Пустая строка и
 * строка из пробелов своим текстом не считаются — их заменит следующий слой.
 */
export function hasLayerText(texts: unknown, key: VisitorTextKey): boolean {
  return layerText(texts, key) !== undefined;
}

/** Текст слоя по ключу; слоя нет или текст в нём не задан — undefined */
function layerText(texts: unknown, key: string): string | undefined {
  return isRecord(texts) ? textOf(texts[key]) : undefined;
}

/** Текст по ключу из config/messages.json — исходный, до правок сервиса и проекта */
export function defaultVisitorText(key: VisitorTextKey): string {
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
    layerText(layers.projectTexts, key) ??
    layerText(layers.serviceTexts, key) ??
    defaultVisitorText(key)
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

/** Что не так с текстом, когда его сохраняют из кабинета */
export type VisitorTextProblem =
  /** Подстановки не из списка: бот уберёт их из текста целиком */
  | { kind: 'unknown_placeholders'; names: string[] }
  /** Открывающая скобка без закрывающей: уйдёт посетителю как есть */
  | { kind: 'unclosed_brace' }
  /** Кроме подстановок в тексте ничего нет: без значений он опустеет */
  | { kind: 'placeholders_only' }
  /** Длиннее предела limit — для ответа на кнопку это предел Telegram */
  | { kind: 'too_long'; limit: number };

/** Предел длины по ключу: у ответа на кнопку свой, у остальных — общий для всех текстов */
function textLimitOf(key: VisitorTextKey): number | null {
  return key.startsWith(CALLBACK_ANSWER_KEY_PREFIX) ? CALLBACK_ANSWER_MAX_LENGTH : null;
}

/**
 * Всё, из-за чего текст нельзя сохранять из кабинета: подстановки не из
 * списка (validateVisitorTemplate), незакрытая скобка, текст из одних
 * подстановок и ответ на кнопку длиннее предела Telegram. Проверка общая:
 * знает только ключ и текст, а не то, кто их сохраняет — проект или сервис.
 */
export function findVisitorTextProblems(key: VisitorTextKey, text: string): VisitorTextProblem[] {
  const problems: VisitorTextProblem[] = [];
  const names = validateVisitorTemplate(text);
  if (names.length > 0) {
    problems.push({ kind: 'unknown_placeholders', names });
  }

  const rest = text.replace(PLACEHOLDER_PATTERN, '');
  if (rest.includes('{')) {
    problems.push({ kind: 'unclosed_brace' });
  }
  if (rest.trim() === '' && text !== '') {
    problems.push({ kind: 'placeholders_only' });
  }

  const limit = textLimitOf(key);
  if (limit !== null && text.length > limit) {
    problems.push({ kind: 'too_long', limit });
  }
  return problems;
}

/** Подстановки не из списка: ключ текста → их имена */
export type UnknownPlaceholders = Partial<Record<VisitorTextKey, string[]>>;

/** Незакрытая скобка, текст из одних подстановок, длинный ответ на кнопку: ключ → что не так */
export type BrokenTexts = Partial<Record<VisitorTextKey, VisitorTextProblem[]>>;

/** Проблемы текста разложить по двум спискам: подстановки не из списка и всё прочее */
export function collectTextProblems(
  key: VisitorTextKey,
  text: string,
  unknown: UnknownPlaceholders,
  broken: BrokenTexts
): void {
  for (const problem of findVisitorTextProblems(key, text)) {
    if (problem.kind === 'unknown_placeholders') {
      unknown[key] = problem.names;
    } else {
      broken[key] = [...(broken[key] ?? []), problem];
    }
  }
}

/** Длина текста для посетителя; сообщение Telegram — до 4096 знаков */
export const SERVICE_TEXT_MAX_LENGTH = 1000;

/** Текст для посетителя из тела запроса: абзацы можно, невидимые знаки нельзя; null — не годится */
export function parseVisitorText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  const fits = text.length <= SERVICE_TEXT_MAX_LENGTH;
  return fits && !hasHiddenChars(text, { multiline: true }) ? text : null;
}

/** Метка на месте подстановки без значения; в текстах владельца такого знака нет */
const DROPPED = '\u0000';

/** Знак, вводивший подстановку (запятая, двоеточие, точка с запятой), с пробелами после него */
const INTRODUCING_SIGN = /[,;:][ \t]*$/;

/** Текст после подстановки начинается знаком конца предложения или таким же знаком */
const SENTENCE_SIGN = /^[ \t]*[,.!?]/;

/** Начало текста после подстановки: пробелы до края и знак, вводивший подстановку */
const OPENING_GAP = /^\s*(?:[,;:][ \t]*)?/;

/**
 * Текст для отправки: подстановки заменены значениями. Подстановка без значения
 * (и такая, которой нет в VISITOR_PLACEHOLDERS) уходит целиком — посетитель не
 * должен увидеть «{name}».
 *
 * Правится только место ушедшей подстановки, остальной текст остаётся как
 * написан, вплоть до двойных пробелов и пробела перед точкой («Подождите ...»).
 * На месте ушедшей подстановки остаётся метка, и выравнивается лишь вокруг неё:
 * - между словами остаётся один пробел: «Ваш номер {phone} сохранён» →
 *   «Ваш номер сохранён»;
 * - знак, вводивший подстановку, уходит, если за ней идёт запятая, точка,
 *   вопрос или восклицание: «Здравствуйте, {name}!» → «Здравствуйте!». В конце
 *   текста знак остаётся («Обновили:»): иначе ушёл бы и заголовок вроде
 *   «Выберите пункт:»;
 * - в начале текста ушедшая подстановка уносит пробелы до края и знак после
 *   себя: «{name}, опишите проблему.» → «опишите проблему.»;
 * - переводы строк остаются как написаны: абзацы в текстах сделаны пустой строкой.
 */
export function renderVisitorText(template: string, vars: VisitorTextVars = {}): string {
  let text = template.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    const value = placeholderValue(name, vars);
    return value === '' ? DROPPED : value;
  });

  // Закрытие первого промежутка сдвигает остальные, поэтому каждый раз с начала
  for (let at = text.indexOf(DROPPED); at !== -1; at = text.indexOf(DROPPED)) {
    text = closeGap(text, at);
  }

  return text;
}

/**
 * Закрыть промежуток на месте метки в позиции at: соединить текст до неё и
 * после. На краю текста метка уносит пробелы до края, а в начале — и знак после
 * себя.
 */
function closeGap(text: string, at: number): string {
  const head = text.slice(0, at);
  const tail = text.slice(at + 1);

  if (head.trim() === '') {
    return tail.replace(OPENING_GAP, '');
  }
  if (tail.trim() === '') {
    return head.replace(/\s+$/, '');
  }

  // Введший знак лишний, когда за подстановкой идёт знак конца предложения
  const signDropped = INTRODUCING_SIGN.test(head) && SENTENCE_SIGN.test(tail);
  return joinGap(signDropped ? head.replace(INTRODUCING_SIGN, '') : head, tail);
}

/**
 * Соединить текст до и после промежутка. Пробелы рядом с ним уходят, но между
 * словами остаётся один. Перевод строки и знак конца предложения приклеиваются
 * к слову перед ними.
 */
function joinGap(head: string, tail: string): string {
  const hadSpace = /[ \t]$/.test(head) || /^[ \t]/.test(tail);
  const left = head.replace(/[ \t]+$/, '');
  const right = tail.replace(/^[ \t]+/, '');
  const tight = left.endsWith('\n') || /^[\n,.!?]/.test(right);

  return hadSpace && !tight ? `${left} ${right}` : left + right;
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
 * Откуда взят шаблон: свой текст места отправки (например, приветствие из
 * настроек виджета), тексты проекта, тексты сервиса или config/messages.json
 */
type TextLayer = 'own' | 'project' | 'service' | 'file';

/** Слои текста по порядку старшинства: свой шаблон, проект, сервис */
interface TemplateLayers extends VisitorTextLayers {
  ownTemplate: string | undefined;
}

/**
 * Текст первого слоя, который после подстановки не опустел: свой шаблон →
 * проект → сервис → файл. Слой без текста пропускается молча, а опустевший после подстановки
 * (например, из одной подстановки без значения) — с предупреждением: Telegram
 * отвечает 400 на пустое сообщение, посетителю уходит текст следующего слоя.
 */
function renderLayers(
  projectId: number,
  key: VisitorTextKey,
  layers: TemplateLayers,
  vars: VisitorTextVars
): string {
  const templates: [TextLayer, string | undefined][] = [
    ['own', textOf(layers.ownTemplate)],
    ['project', layerText(layers.projectTexts, key)],
    ['service', layerText(layers.serviceTexts, key)],
    ['file', defaultVisitorText(key)],
  ];

  let text = '';
  for (const [layer, template] of templates) {
    if (template === undefined) {
      continue;
    }
    text = renderVisitorText(template, vars);
    if (text.trim() !== '') {
      return text;
    }
    logger.warn({ projectId, key, layer }, 'Visitor text is empty after substitution');
  }

  return text;
}

/**
 * Готовый текст для посетителя по ключу: тексты проекта и сервиса берутся из
 * базы, site — название проекта, service и help — из настроек сервиса. Значения
 * вызывающего главнее. Опустевший после подстановки слой сменяется следующим
 * (renderLayers). Проект не найден — исключение: это ошибка кода, а не посетителя.
 *
 * @param ownTemplate - свой текст места отправки, старше текстов проекта
 *   (приветствие из настроек виджета); пусто или одни пробелы — не задан
 */
export async function getVisitorText(
  projectId: number,
  key: VisitorTextKey,
  vars: VisitorTextVars = {},
  ownTemplate?: string
): Promise<string> {
  const [project, settings] = await Promise.all([
    projectRepository.findById(projectId),
    serviceSettingsRepository.get(),
  ]);
  if (project === null) {
    throw new Error(`Project #${String(projectId)} not found: visitor text "${key}"`);
  }

  return renderLayers(
    projectId,
    key,
    { ownTemplate, projectTexts: project.texts, serviceTexts: settings?.texts },
    { site: project.name, ...serviceVars(settings?.substitutions), ...vars }
  );
}
