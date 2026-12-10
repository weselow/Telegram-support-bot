import { projectRepository } from '../db/repositories/project.repository.js';
import { userRepository } from '../db/repositories/user.repository.js';
import { resolveProjectSettings, defaultSettings, isValidTimeZone } from '../config/settings.js';
import type { Settings } from '../config/settings.js';
import { logger } from '../utils/logger.js';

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

/** Настройки проекта, к которому относится посетитель; нет посетителя — ошибка */
export async function getSettingsForUser(userId: string): Promise<Settings> {
  const user = await userRepository.findById(userId);
  if (!user) {
    throw new Error(`User ${userId} not found, cannot read project settings`);
  }

  return getProjectSettings(user.projectId);
}
