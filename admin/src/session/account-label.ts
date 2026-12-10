import type { Me } from '../api/me'

/** Как назвать вошедшего: имя, иначе @имя в Telegram, иначе номер аккаунта */
export function accountName(me: Me): string {
  const { name, tgUsername, id } = me.account
  return name ?? (tgUsername ? `@${tgUsername}` : `Аккаунт №${String(id)}`)
}

/** Одна-две буквы для кружка с инициалами */
export function accountInitials(me: Me): string {
  const source = me.account.name ?? me.account.tgUsername ?? ''
  const letters = source
    .split(/[\s_.-]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
  return letters || '?'
}
