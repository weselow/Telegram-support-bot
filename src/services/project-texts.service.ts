import type { Prisma, Project } from '../generated/prisma/client.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { serviceSettingsRepository } from '../db/repositories/service-settings.repository.js';
import { hasHiddenChars } from '../utils/hidden-chars.js';
import { logger } from '../utils/logger.js';
import { SERVICE_TEXT_MAX_LENGTH } from './service-settings.service.js';
import {
  findVisitorTextProblems,
  hasLayerText,
  isVisitorTextKey,
  resolveVisitorTemplate,
  VISITOR_TEXT_KEYS,
  type VisitorTextKey,
  type VisitorTextProblem,
} from './visitor-texts.service.js';

/**
 * Вкладка «Тексты»: свои тексты проекта для посетителя поверх текстов сервиса.
 * Хранится в projects.texts (JSON) плоским объектом { "<точечный ключ>": "<текст>" },
 * как тексты сервиса; читает их слой текстов (visitor-texts.service): свой текст
 * проекта → текст сервиса → config/messages.json.
 *
 * Хранятся только изменённые тексты: пустое поле и текст, совпавший с текстом
 * сервиса, убирают ключ. «По умолчанию» на экране — текст сервиса, а не файла.
 */

/**
 * Приветствие чата на сайте правится на вкладке «Виджет» — один источник,
 * поэтому на экран текстов этот ключ не попадает
 */
const WIDGET_GREETING_KEY = 'webOnboarding.welcome';

/** Группа текстов экрана */
interface TextGroup {
  readonly title: string;
  readonly keys: readonly VisitorTextKey[];
}

/** Ключ вне названных групп всё равно попадает на экран — в эту группу, последнюю */
const OTHER_GROUP = 'Прочее';

/** Группы в порядке макета (settings-texts.html); ключи внутри группы — как перечислены */
const TEXT_GROUPS = [
  { title: 'Приветствие', keys: ['welcome'] },
  {
    title: 'Просьба оставить телефон',
    keys: [
      'onboarding.askPhoneNew',
      'onboarding.askPhoneExisting',
      'onboarding.askPhoneChange',
      'onboarding.phoneSaved',
      'onboarding.phoneSkipped',
      'onboarding.phoneConfirmed',
      'onboarding.phoneUpdated',
      'phone.requestWithPhone',
      'phone.requestWithoutPhone',
      'phone.sendContact',
      'phone.wrongContact',
      'phone.noTicket',
      'phone.alreadySaved',
      'phone.updated',
    ],
  },
  {
    title: 'Обращение принято и закрыто',
    keys: ['onboarding.ticketCreated', 'ticketCreated', 'autoclose.client'],
  },
  {
    title: 'Если что-то пошло не так',
    keys: [
      'deliveryFailed',
      'rateLimitError',
      'technicalError',
      'unsupportedMessageType',
      'ticketCreateError',
    ],
  },
  {
    title: 'Ответы на кнопки',
    keys: [
      'callbacks.thanksClosed',
      'callbacks.alreadyClosed',
      'callbacks.closeError',
      'callbacks.ticketNotFound',
      'callbacks.notYourTicket',
      'callbacks.phoneConfirmed',
      'callbacks.userNotFound',
      'callbacks.unknownCommand',
    ],
  },
] as const satisfies readonly TextGroup[];

/**
 * Все тексты экрана по порядку с их группой: группы по порядку, ключи внутри —
 * как перечислены, ключ вне групп — в конце.
 */
const SHOWN_TEXTS: readonly (readonly [VisitorTextKey, string])[] = shownTexts();

function shownTexts(): [VisitorTextKey, string][] {
  const listed = new Set<VisitorTextKey>(TEXT_GROUPS.flatMap((group) => [...group.keys]));
  const rest = VISITOR_TEXT_KEYS.filter((key) => !listed.has(key) && key !== WIDGET_GREETING_KEY);
  const of = (group: string) => (key: VisitorTextKey): [VisitorTextKey, string] => [key, group];
  const grouped = TEXT_GROUPS.flatMap((group) => group.keys.map(of(group.title)));
  return [...grouped, ...rest.map(of(OTHER_GROUP))];
}

export interface ProjectTextView {
  key: VisitorTextKey;
  /** Название группы экрана: «Приветствие», «Ответы на кнопки»… */
  group: string;
  /** Свои текст проекта; своего нет — текст сервиса */
  text: string;
  /** Текст сервиса; его вернёт пустое поле */
  defaultText: string;
  /** У проекта есть свой текст по ключу */
  changed: boolean;
}

export interface ProjectTextsView {
  texts: ProjectTextView[];
}

/** Тексты, которые прислали: только изменённые ключи; пустая строка — убрать свой текст */
export type ProjectTextsInput = Partial<Record<VisitorTextKey, string>>;

/** Подстановки не из списка: ключ текста → их имена */
type UnknownPlaceholders = Partial<Record<VisitorTextKey, string[]>>;

/** Незакрытая скобка, текст из одних подстановок, длинный ответ на кнопку: ключ → что не так */
type BrokenTexts = Partial<Record<VisitorTextKey, VisitorTextProblem[]>>;

export type ProjectTextsParse =
  | { status: 'ok'; texts: ProjectTextsInput }
  /** Тело не того вида: не объект, неизвестный ключ, не строка, длиннее предела, невидимые знаки */
  | { status: 'invalid'; field: string }
  | { status: 'unknown_placeholders'; texts: UnknownPlaceholders }
  | { status: 'broken'; texts: BrokenTexts }
  /** Прислали приветствие чата на сайте — оно правится на вкладке «Виджет» */
  | { status: 'edited_elsewhere' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Текст сервиса по ключу: то, что вернётся на место удалённого своего текста */
function serviceTextOf(key: VisitorTextKey, serviceTexts: unknown): string {
  return resolveVisitorTemplate(key, { projectTexts: null, serviceTexts });
}

/** Тексты экрана по порядку: свой текст проекта или текст сервиса, и он же — по умолчанию */
function buildTextViews(projectTexts: unknown, serviceTexts: unknown): ProjectTextsView {
  return {
    texts: SHOWN_TEXTS.map(([key, group]) => ({
      key,
      group,
      text: resolveVisitorTemplate(key, { projectTexts, serviceTexts }),
      defaultText: serviceTextOf(key, serviceTexts),
      changed: hasLayerText(projectTexts, key),
    })),
  };
}

/** Вкладка «Тексты»: свои тексты проекта или тексты сервиса — и тексты сервиса как по умолчанию */
export async function getProjectTextsView(project: Project): Promise<ProjectTextsView> {
  const settings = await serviceSettingsRepository.get();
  return buildTextViews(project.texts, settings?.texts);
}

/** Текст для посетителя: абзацы можно, невидимые знаки нельзя; null — не годится */
function parseText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  const fits = text.length <= SERVICE_TEXT_MAX_LENGTH;
  return fits && !hasHiddenChars(text, { multiline: true }) ? text : null;
}

/** Проблемы текста разложить по двум спискам: подстановки не из списка и всё прочее */
function collectProblems(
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

/**
 * Тело PUT вкладки: { texts: { <ключ>: <текст> } }. Не объект, неизвестный ключ,
 * не строка, длиннее предела, невидимые знаки — invalid с именем поля; подстановка
 * не из списка — unknown_placeholders; незакрытая скобка, текст из одних
 * подстановок и ответ на кнопку длиннее 200 знаков — broken.
 */
export function parseProjectTexts(body: unknown): ProjectTextsParse {
  if (!isRecord(body) || !isRecord(body.texts)) {
    return { status: 'invalid', field: isRecord(body) ? 'texts' : 'body' };
  }
  const texts: ProjectTextsInput = {};
  const unknown: UnknownPlaceholders = {};
  const broken: BrokenTexts = {};
  for (const [key, raw] of Object.entries(body.texts)) {
    if (key === WIDGET_GREETING_KEY) {
      return { status: 'edited_elsewhere' };
    }
    const text = parseText(raw);
    if (!isVisitorTextKey(key) || text === null) {
      return { status: 'invalid', field: `texts.${key}` };
    }
    texts[key] = text;
    collectProblems(key, text, unknown, broken);
  }
  if (Object.keys(unknown).length > 0) {
    return { status: 'unknown_placeholders', texts: unknown };
  }
  if (Object.keys(broken).length > 0) {
    return { status: 'broken', texts: broken };
  }
  return { status: 'ok', texts };
}

/**
 * Сохранённые тексты проекта — только строки: прочее в столбце испорчено,
 * слой текстов его не читает.
 */
function storedTexts(stored: unknown): Record<string, string> {
  if (!isRecord(stored)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  );
}

interface MergedTexts {
  /** Что запишется в projects.texts */
  texts: Prisma.InputJsonObject;
  /** Ключи, у которых теперь свой текст */
  saved: string[];
  /** Ключи, у которых свой текст убран */
  removed: string[];
}

/**
 * Сохранённые тексты с учётом присланного: пустая строка убирает свой текст,
 * совпавший с текстом сервиса не хранится, ключи вне запроса — как были.
 */
function mergeTexts(stored: unknown, input: ProjectTextsInput, serviceTexts: unknown): MergedTexts {
  const texts = new Map<string, string>(Object.entries(storedTexts(stored)));
  const saved: string[] = [];
  const removed: string[] = [];
  for (const key of VISITOR_TEXT_KEYS) {
    const text = input[key];
    if (text === undefined) {
      continue;
    }
    const own = text !== '' && text !== serviceTextOf(key, serviceTexts);
    if (own) {
      texts.set(key, text);
      saved.push(key);
    } else {
      texts.delete(key);
      removed.push(key);
    }
  }
  return { texts: Object.fromEntries(texts), saved, removed };
}

/**
 * Сохранить изменённые тексты и вернуть новый вид экрана. Запрос сливается с
 * сохранёнными: ключи вне запроса не трогаются. Присланное уже проверено
 * (parseProjectTexts). Новые тексты действуют со следующего сообщения бота.
 */
export async function saveProjectTexts(
  project: Project,
  input: ProjectTextsInput
): Promise<ProjectTextsView> {
  const serviceTexts = (await serviceSettingsRepository.get())?.texts;
  if (Object.keys(input).length === 0) {
    return buildTextViews(project.texts, serviceTexts);
  }
  const { texts, saved, removed } = mergeTexts(project.texts, input, serviceTexts);
  const updated = await projectRepository.updateTexts(project.id, texts);
  logger.info(
    { projectId: project.id, accountId: project.accountId, saved, removed },
    'Project texts saved'
  );
  return buildTextViews(updated.texts, serviceTexts);
}
