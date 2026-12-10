import { ApiError, describeError } from '../../api/client'
import type { AccessAction } from '../../api/invites'

const DONE: Record<AccessAction, (who: string) => string> = {
  approve: (who) => `${who} допущен к сервису.`,
  reject: (who) => `Заявка ${who} отклонена.`,
  block: (who) => `Доступ ${who} закрыт.`,
  unblock: (who) => `Доступ ${who} возвращён.`,
}

function botReport(notified: boolean): string {
  return notified
    ? ' Служебный бот сообщил об этом.'
    : ' Сообщить через служебного бота не получилось: человек ещё не открывал бота или бот недоступен.'
}

/** Итог решения по аккаунту — для строки над таблицами */
export function decisionText(who: string, action: AccessAction, notified: boolean): string {
  return DONE[action](who) + botReport(notified)
}

/** Итог приглашения по @имени */
export function invitationText(who: string): string {
  return `${who} приглашён. Он сможет войти сразу, заявка ему не понадобится.`
}

/** Где на экране строка человека, о котором отказ: в заявках, в аккаунтах или нигде */
export type RowPlace = 'applications' | 'accounts' | null

const PLACE_NAMES = { applications: 'заявок', accounts: 'аккаунтов' } as const

/** С этим @именем уже входили: решать по строке, а не приглашением */
function usernameHasAccountText(who: string, place: RowPlace): string {
  if (place === null) {
    return `${who} уже входил в кабинет, но заявку пока не оставил. Когда оставит, она появится в списке заявок — решите там.`
  }
  return `${who} уже есть среди ${PLACE_NAMES[place]} — решите там, строка подсвечена.`
}

const REFUSALS: Record<string, (who: string, place: RowPlace) => string> = {
  ACCOUNT_STATE_CHANGED: () => 'Состояние аккаунта уже изменилось — возможно, решил другой владелец сервиса. Список обновлён.',
  SERVICE_OWNER_PROTECTED: () => 'Владельцу сервиса нельзя закрыть доступ.',
  NOT_FOUND: () => 'Такого аккаунта больше нет. Список обновлён.',
  INVALID_USERNAME: () =>
    'Имя в Telegram — от 5 до 32 знаков: латинские буквы, цифры и подчёркивание, первая — буква.',
  USERNAME_HAS_ACCOUNT: usernameHasAccountText,
  ACCOUNT_BLOCKED: (who) => `Доступ ${who} закрыт. Чтобы открыть его, нажмите «Вернуть доступ» в списке аккаунтов.`,
  ALREADY_INVITED: (who) => `${who} уже приглашён и сможет войти, когда откроет кабинет.`,
}

/** Коды отказа приглашения, у которых есть строка человека в списках — её подсветить */
export const REFUSALS_WITH_ROW = new Set(['USERNAME_HAS_ACCOUNT', 'ACCOUNT_BLOCKED', 'ALREADY_INVITED'])

/** Отказ сервера понятными словами: известный код — своим текстом, прочее — общим */
export function refusalText(error: unknown, who: string, place: RowPlace = null): string {
  const refusal = error instanceof ApiError ? REFUSALS[error.code] : undefined
  return refusal ? refusal(who, place) : describeError(error)
}
