import { ApiError, describeError } from '../../api/client'
import type { AccessAction, InvitationResult } from '../../api/invites'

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
export function invitationText(who: string, result: InvitationResult): string {
  if (result.result === 'approved') {
    return `${who} уже оставлял заявку — доступ открыт.${botReport(result.notified)}`
  }
  return `${who} приглашён. Он сможет войти сразу, заявка ему не понадобится.`
}

const REFUSALS: Record<string, (who: string) => string> = {
  ACCOUNT_STATE_CHANGED: () => 'Состояние аккаунта уже изменилось — возможно, решил другой владелец сервиса. Список обновлён.',
  SERVICE_OWNER_PROTECTED: () => 'Владельцу сервиса нельзя закрыть доступ.',
  NOT_FOUND: () => 'Такого аккаунта больше нет. Список обновлён.',
  INVALID_USERNAME: () =>
    'Имя в Telegram — от 5 до 32 знаков: латинские буквы, цифры и подчёркивание, первая — буква.',
  ALREADY_HAS_ACCESS: (who) => `У ${who} уже есть доступ.`,
  ACCOUNT_BLOCKED: (who) => `Доступ ${who} закрыт. Чтобы открыть его, нажмите «Вернуть доступ» в списке аккаунтов.`,
  ALREADY_INVITED: (who) => `${who} уже приглашён и сможет войти, когда откроет кабинет.`,
}

/** Отказ сервера понятными словами: известный код — своим текстом, прочее — общим */
export function refusalText(error: unknown, who: string): string {
  const refusal = error instanceof ApiError ? REFUSALS[error.code] : undefined
  return refusal ? refusal(who) : describeError(error)
}
