import { useCallback, useEffect, useState } from 'react'
import { ApiError, describeError } from '../../api/client'
import {
  decideAccess,
  getServiceAccounts,
  inviteByUsername,
  setProjectLimit,
  type AccessAction,
  type ServiceAccount,
  type ServiceAccounts,
} from '../../api/invites'
import { useSession } from '../../session/session-context'
import {
  decisionText,
  INVALID_PROJECT_LIMIT_TEXT,
  invitationText,
  projectLimitText,
  refusalText,
  REFUSALS_WITH_ROW,
  type RowPlace,
} from './access-texts'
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

/** @имя так, как его хранит сервер: без @ и в нижнем регистре */
function normalizeUsername(username: string): string {
  return username.trim().replace(/^@/, '').toLowerCase()
}

/** В каком списке строка с этим @именем; заявки — первыми: там решение ждёт */
function placeOf(data: ServiceAccounts | null, username: string): RowPlace {
  if (data?.applications.some((item) => item.tgUsername === username)) {
    return 'applications'
  }
  if (data?.accounts.some((item) => item.tgUsername === username)) {
    return 'accounts'
  }
  return null
}

/** Отказ приглашения, у которого есть строка человека в списках */
function hasRow(error: unknown): boolean {
  return error instanceof ApiError && REFUSALS_WITH_ROW.has(error.code)
}

/** Приглашения и заявки (макет docs/saas-platform/mockups/invites.html) */
export function InvitesPage() {
  const { state } = useSession()
  const myAccountId = state.status === 'ready' ? state.me.account.id : null
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  /** @имя, чью строку подсветить после отказа приглашения */
  const [highlight, setHighlight] = useState<string | null>(null)

  /** Свежий список; null — не загрузился (на экране остаётся прежний) */
  const refresh = useCallback(async (): Promise<ServiceAccounts | null> => {
    try {
      const data = await getServiceAccounts()
      setListing({ status: 'ready', data })
      return data
    } catch (error) {
      setListing((current) =>
        current.status === 'ready' ? current : { status: 'error', message: describeError(error) },
      )
      return null
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (highlight !== null) {
      document.querySelector('tr.highlight')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [highlight])

  const decide = async (person: Person, action: AccessAction) => {
    setBusyId(person.id)
    setNotice(null)
    setHighlight(null)
    try {
      const result = await decideAccess(person.id, action)
      setNotice({ tone: 'ok', text: decisionText(personLabel(person), action, result.notified) })
    } catch (error) {
      setNotice({ tone: 'bad', text: refusalText(error, personLabel(person)) })
    }
    await refresh()
    setBusyId(null)
  }

  const saveLimit = async (person: ServiceAccount, limit: number | null) => {
    setNotice(null)
    setHighlight(null)
    if (limit !== null && Number.isNaN(limit)) {
      setNotice({ tone: 'bad', text: INVALID_PROJECT_LIMIT_TEXT })
      return
    }
    setBusyId(person.id)
    try {
      const result = await setProjectLimit(person.id, limit)
      setNotice({ tone: 'ok', text: projectLimitText(personLabel(person), result, person.projectCount) })
    } catch (error) {
      setNotice({ tone: 'bad', text: refusalText(error, personLabel(person)) })
    }
    await refresh()
    setBusyId(null)
  }

  const invite = async (username: string): Promise<boolean> => {
    const who = `@${username.trim().replace(/^@/, '')}`
    setNotice(null)
    setHighlight(null)
    try {
      await inviteByUsername(username)
      setNotice({ tone: 'ok', text: invitationText(who) })
      await refresh()
      return true
    } catch (error) {
      const place = hasRow(error) ? placeOf(await refresh(), normalizeUsername(username)) : null
      setHighlight(place === null ? null : normalizeUsername(username))
      setNotice({ tone: 'bad', text: refusalText(error, who, place) })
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
            highlight={highlight}
            busyId={busyId}
            onDecide={(person, action) => void decide(person, action)}
          />
          <AccountsCard
            accounts={listing.data.accounts}
            defaultProjectLimit={listing.data.defaultProjectLimit}
            myAccountId={myAccountId}
            highlight={highlight}
            busyId={busyId}
            onDecide={(person, action) => void decide(person, action)}
            onSetLimit={(person, limit) => void saveLimit(person, limit)}
          />
        </>
      )}
    </div>
  )
}
