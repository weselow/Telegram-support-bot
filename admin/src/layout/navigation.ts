import type { WizardStepName } from '../api/wizard'

/**
 * Пункты меню и вкладок кабинета. Адреса — относительно /admin/.
 * Страницы разделов правятся в своих файлах; этот список меняется, только
 * когда появляется новый раздел.
 */

export interface NavItem {
  /** Последняя часть адреса внутри проекта или полный адрес вне проекта */
  path: string
  label: string
}

/** Разделы проекта: /projects/:projectId/<path> */
export const PROJECT_SECTIONS: readonly NavItem[] = [
  { path: 'summary', label: 'Сводка' },
  { path: 'tickets', label: 'Обращения' },
  { path: 'leads', label: 'Лиды' },
  { path: 'logs', label: 'Журнал' },
  { path: 'settings', label: 'Настройки' },
]

/** Вкладки настроек проекта: /projects/:projectId/settings/<path> */
export const SETTINGS_TABS: readonly NavItem[] = [
  { path: 'site', label: 'Сайт' },
  { path: 'telegram', label: 'Telegram' },
  { path: 'widget', label: 'Виджет' },
  { path: 'timing', label: 'Сроки' },
  { path: 'texts', label: 'Тексты' },
]

/** Разделы аккаунта — видны всем вошедшим */
export const ACCOUNT_SECTIONS: readonly NavItem[] = [{ path: '/projects', label: 'Все проекты' }]

/** Разделы владельца сервиса — видны только ему */
export const SERVICE_SECTIONS: readonly NavItem[] = [
  { path: '/invites', label: 'Приглашения' },
  { path: '/service-settings', label: 'Настройки сервиса' },
]

export interface WizardStep extends NavItem {
  path: WizardStepName
  hint: string
}

/**
 * Шаги мастера подключения. Первый шаг заводит проект (/projects/new),
 * остальные идут уже по нему: /projects/:projectId/setup/<path>
 */
export const WIZARD_STEPS: readonly WizardStep[] = [
  { path: 'site', label: 'Сайт', hint: 'название и адрес' },
  { path: 'bot', label: 'Бот', hint: 'свой бот для ответов' },
  { path: 'group', label: 'Группа', hint: 'где работают сотрудники' },
  { path: 'snippet', label: 'Код на сайт', hint: 'одна строка в шаблон' },
  { path: 'first-message', label: 'Первое сообщение', hint: 'проверка связи' },
]
