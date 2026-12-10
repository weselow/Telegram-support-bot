import type { AccessAction, ServiceAccount } from '../../api/invites'
import { ConfirmAction } from './ConfirmAction'
import { formatWhen, personLabel, plural } from './format'
import { ProjectLimitField } from './ProjectLimitField'

interface AccountsCardProps {
  accounts: ServiceAccount[]
  defaultProjectLimit: number
  myAccountId: number | null
  /** @имя, чью строку подсветить; null — никакую */
  highlight: string | null
  busyId: number | null
  onDecide: (person: ServiceAccount, action: AccessAction) => void
  /** limit: целое, null — общий предел, NaN — в поле не число из допустимых */
  onSetLimit: (person: ServiceAccount, limit: number | null) => void
}

interface RowProps {
  account: ServiceAccount
  defaultProjectLimit: number
  isMe: boolean
  highlighted: boolean
  busy: boolean
  onDecide: (action: AccessAction) => void
  onSetLimit: (limit: number | null) => void
}

/** Закрыть или вернуть доступ; себе и владельцам сервиса — ничего */
function AccountAction({ account, isMe, busy, onDecide }: RowProps) {
  if (isMe || account.isServiceOwner) {
    return null
  }
  if (account.status === 'BLOCKED') {
    return (
      <button className="btn small" type="button" disabled={busy} onClick={() => { onDecide('unblock') }}>
        Вернуть доступ
      </button>
    )
  }
  return (
    <ConfirmAction
      label="Закрыть доступ"
      question="Закрыть доступ?"
      confirmLabel="Да, закрыть"
      disabled={busy}
      onConfirm={() => { onDecide('block') }}
    />
  )
}

function AccountRow(props: RowProps) {
  const { account, defaultProjectLimit, isMe, highlighted, busy, onSetLimit } = props
  const blocked = account.status === 'BLOCKED'
  return (
    <tr className={highlighted ? 'highlight' : undefined}>
      <td>
        {personLabel(account)}{' '}
        {isMe ? (
          <span className="caption">— это вы</span>
        ) : (
          account.isServiceOwner && <span className="caption">— владелец сервиса</span>
        )}
      </td>
      <td>
        <span className="tag">
          <span className={blocked ? 'dot bad' : 'dot ok'} />
          {blocked ? 'Заблокирован' : 'Допущен'}
        </span>
      </td>
      <td className="num">
        <span className="limit-cell">
          {account.projectCount} из
          <ProjectLimitField
            key={account.customProjectLimit ?? 'default'}
            who={personLabel(account)}
            customLimit={account.customProjectLimit}
            defaultLimit={defaultProjectLimit}
            busy={busy}
            onSave={onSetLimit}
          />
        </span>
      </td>
      <td className={account.lastLoginAt ? 'hide-narrow muted num' : 'hide-narrow muted'}>
        {account.lastLoginAt ? formatWhen(account.lastLoginAt) : 'ещё не входил'}
      </td>
      <td>
        <AccountAction {...props} />
      </td>
    </tr>
  )
}

/** Аккаунты с доступом и с закрытым доступом */
export function AccountsCard(props: AccountsCardProps) {
  const { accounts, defaultProjectLimit, myAccountId, highlight, busyId, onDecide, onSetLimit } = props
  return (
    <section className="card" aria-labelledby="accounts-heading">
      <div className="card-head">
        <h2 id="accounts-heading">Аккаунты</h2>
        <span className="caption">{plural(accounts.length, ['аккаунт', 'аккаунта', 'аккаунтов'])}</span>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Кто</th>
            <th>Состояние</th>
            <th>Проектов</th>
            <th className="hide-narrow">Последний вход</th>
            <th>
              <span className="visually-hidden">Доступ</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              defaultProjectLimit={defaultProjectLimit}
              isMe={account.id === myAccountId}
              highlighted={highlight !== null && account.tgUsername === highlight}
              busy={busyId === account.id}
              onDecide={(action) => {
                onDecide(account, action)
              }}
              onSetLimit={(limit) => {
                onSetLimit(account, limit)
              }}
            />
          ))}
        </tbody>
      </table>
      <p className="caption accounts-hint">
        Проектов: сколько создано и сколько можно. Пустое поле — общий предел,{' '}
        {plural(defaultProjectLimit, ['проект', 'проекта', 'проектов'])}. Если уменьшить число, созданные
        проекты остаются.
      </p>
      <p className="caption accounts-hint">
        {accounts.length > 1
          ? 'Если закрыть доступ, человек не сможет войти в кабинет. Его проекты не удаляются и продолжают принимать обращения.'
          : 'Пока сервисом пользуетесь только вы. Пригласите человека по имени в Telegram — строка выше.'}
      </p>
    </section>
  )
}
