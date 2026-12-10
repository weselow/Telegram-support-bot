import { describe, expect, it } from 'vitest'
import { meOf } from '../test/render-app'
import { accountInitials, accountName } from './account-label'

describe('account-label', () => {
  it('should prefer the name, then @username, then the account number', () => {
    const me = meOf('owner')
    expect(accountName(me)).toBe('Виктор Сергеев')
    expect(accountName({ ...me, account: { ...me.account, name: null } })).toBe('@viktor')
    expect(accountName({ ...me, account: { ...me.account, name: null, tgUsername: null } })).toBe(
      'Аккаунт №1',
    )
  })

  it('should build up to two initials', () => {
    const me = meOf('owner')
    expect(accountInitials(me)).toBe('ВС')
    expect(accountInitials({ ...me, account: { ...me.account, name: null, tgUsername: 'ivan_petrov' } })).toBe('IP')
    expect(accountInitials({ ...me, account: { ...me.account, name: null, tgUsername: null } })).toBe('?')
  })
})
