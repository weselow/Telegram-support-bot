import type { Account, Project } from '../generated/prisma/client.js';
import { accountRepository } from '../db/repositories/account.repository.js';
import { projectRepository } from '../db/repositories/project.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { resolveProjectSettings, defaultSettings, isValidTimeZone } from '../config/settings.js';
import type { Settings } from '../config/settings.js';
import { logger } from '../utils/logger.js';
import { captureError } from '../config/sentry.js';

/**
 * Сроки напоминаний, срок автозакрытия и часовой пояс проекта: своё значение
 * проекта, а где оно не задано (NULL) — значение из config/settings.json.
 *
 * Сроки читаются в момент постановки задачи в очередь. Смена настроек проекта
 * действует на новые обращения и новые постановки; задачи, уже стоящие в очереди,
 * сработают со старым сроком. Текст напоминания и сообщения об автозакрытии берёт
 * настройки в момент срабатывания.
 */
export async function getProjectSettings(projectId: number): Promise<Settings> {
  const project = await projectRepository.findById(projectId);
  if (!project) {
    // Внешний ключ users.project_id такого не допускает; на всякий случай не роняем показ
    logger.warn({ projectId }, 'Project not found, default settings used');
    return defaultSettings;
  }

  if (project.timezone !== null && !isValidTimeZone(project.timezone)) {
    logger.warn(
      { projectId, timezone: project.timezone },
      'Project has an unknown time zone, default one used'
    );
  }

  return resolveProjectSettings(project);
}

/** Telegram-номер старшего: выбранный в проекте, иначе владелец аккаунта; null — не известен */
export function escalationRecipientOf(
  project: Pick<Project, 'escalationTgUserId'>,
  account: Pick<Account, 'tgUserId'> | null
): bigint | null {
  return project.escalationTgUserId ?? account?.tgUserId ?? null;
}

/**
 * Кому слать «сообщение старшему» по обращениям проекта: выбранному на вкладке
 * «Сроки», иначе владельцу аккаунта; null — не известен никто из них.
 */
export async function getEscalationRecipient(projectId: number): Promise<bigint | null> {
  const project = await projectRepository.findById(projectId);
  if (!project) {
    return null;
  }
  if (project.escalationTgUserId !== null) {
    return project.escalationTgUserId;
  }
  return escalationRecipientOf(project, await accountRepository.findById(project.accountId));
}

/** Настройки проекта, к которому относится посетитель; нет посетителя — ошибка */
export async function getSettingsForUser(userId: string): Promise<Settings> {
  const user = await userRepository.findById(userId);
  if (!user) {
    throw new Error(`User ${userId} not found, cannot read project settings`);
  }

  return getProjectSettings(user.projectId);
}

/**
 * Настройки для постановки таймеров: сбой чтения посетителя или проекта в базе не
 * должен стоить обращению напоминаний, поэтому при сбое берутся значения по умолчанию
 * из config/settings.json, а сбой уходит в журнал и в Sentry. Посетителя, которого
 * нет в базе, это не касается — такая ошибка пробрасывается, как в getSettingsForUser.
 */
export async function getSettingsForUserOrDefaults(
  userId: string,
  action: string
): Promise<Settings> {
  const fallback = (error: unknown): Settings => {
    logger.error(
      { error, userId, action },
      'Cannot read project settings, default settings used'
    );
    captureError(error, { action, userId });
    return defaultSettings;
  };

  let user;
  try {
    user = await userRepository.findById(userId);
  } catch (error) {
    return fallback(error);
  }
  if (!user) {
    throw new Error(`User ${userId} not found, cannot read project settings`);
  }

  try {
    return await getProjectSettings(user.projectId);
  } catch (error) {
    return fallback(error);
  }
}
