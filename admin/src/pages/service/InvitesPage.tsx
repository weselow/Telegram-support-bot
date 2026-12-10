import { useCallback, useEffect, useState } from 'react'
import { describeError } from '../../api/client'
import {
  decideAccess,
  getServiceAccounts,
  inviteByUsername,
  type AccessAction,
  type ServiceAccounts,
} from '../../api/invites'
import { useSession } from '../../session/session-context'
import { decisionText, invitationText, refusalText } from './access-texts'
import { AccountsCard } from './AccountsCard'
import { ApplicationsCard } from './ApplicationsCard'
import { personLabel } from './format'
import { InviteForm } from './InviteForm'
import './invites.css'

type Listing =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: ServiceAccounts }

interface Notice {
  tone: 'ok' | 'bad'
  text: string
}

type Person = Parameters<typeof personLabel>[0]

/** Приглашения и заявки (макет docs/saas-platform/mockups/invites.html) */
export function InvitesPage() {
  const { state } = useSession()
  const myAccountId = state.status === 'ready' ? state.me.account.id : null
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)

  const refresh = useCallback(async () => {
    try {
      const data = await getServiceAccounts()
      setListing({ status: 'ready', data })
    } catch (error) {
      setListing((current) =>
        current.status === 'ready' ? current : { status: 'error', message: describeError(error) },
      )
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const decide = async (person: Person, action: AccessAction) => {
    setBusyId(person.id)
    setNotice(null)
    try {
      const result = await decideAccess(person.id, action)
      setNotice({ tone: 'ok', text: decisionText(personLabel(person), action, result.notified) })
    } catch (error) {
      setNotice({ tone: 'bad', text: refusalText(error, personLabel(person)) })
    }
    await refresh()
    setBusyId(null)
  }

  const invite = async (username: string): Promise<boolean> => {
    const who = `@${username.trim().replace(/^@/, '')}`
    setNotice(null)
    try {
      const result = await inviteByUsername(username)
      setNotice({ tone: 'ok', text: invitationText(who, result) })
      await refresh()
      return true
    } catch (error) {
      setNotice({ tone: 'bad', text: refusalText(error, who) })
      return false
    }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Приглашения</h1>
          <p className="muted">
            Кто может пользоваться сервисом. Этот экран видите только вы — владелец сервиса.
          </p>
        </div>
      </div>
      {notice && (
        <div className={`notice ${notice.tone}`} role={notice.tone === 'bad' ? 'alert' : 'status'}>
          <span className={`dot ${notice.tone}`} />
          <p>{notice.text}</p>
        </div>
      )}
      <InviteForm onInvite={invite} />
      {listing.status === 'loading' && (
        <p className="muted" role="status">
          Загружаем заявки и аккаунты…
        </p>
      )}
      {listing.status === 'error' && (
        <div className="notice bad" role="alert">
          <span className="dot bad" />
          <div>
            <p>Не получилось загрузить заявки и аккаунты. {listing.message}</p>
            <button className="btn small" type="button" onClick={() => void refresh()}>
              Попробовать снова
            </button>
          </div>
        </div>
      )}
      {listing.status === 'ready' && (
        <>
          <ApplicationsCard
            applications={listing.data.applications}
            busyId={busyId}
            onDecide={(person, action) => void decide(person, action)}
          />
          <AccountsCard
            accounts={listing.data.accounts}
            myAccountId={myAccountId}
            busyId={busyId}
            onDecide={(person, action) => void decide(person, action)}
          />
        </>
      )}
    </div>
  )
}
