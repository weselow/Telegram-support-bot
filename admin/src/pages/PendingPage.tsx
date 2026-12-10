import { useState, type SyntheticEvent } from 'react'
import { ApiError, describeError } from '../api/client'
import { submitApplication } from '../api/invites'
import { CenteredCard } from '../layout/CenteredCard'
import { accountName } from '../session/account-label'
import { useSession } from '../session/session-context'
import { SignOutButton } from '../session/SignOutButton'

const SITE_MIN_LENGTH = 3
const SITE_MAX_LENGTH = 200
const NOTE_MAX_LENGTH = 500

const REFUSALS: Record<string, string> = {
  INVALID_SITE: 'Проверьте адрес сайта: от 3 до 200 знаков, одной строкой.',
  INVALID_NOTE: 'Пара слов о себе — не длиннее 500 знаков.',
  ACCOUNT_NOT_PENDING:
    'Заявка больше не нужна: решение по вашему аккаунту уже принято. Обновите страницу.',
}

function refusalText(error: unknown): string {
  const known = error instanceof ApiError ? REFUSALS[error.code] : undefined
  return known ?? describeError(error)
}

/** Поданная заявка: сайт и пара слов */
interface SentApplication {
  site: string
  note: string | null
}

interface ApplicationFormProps {
  name: string
  /** Прежняя заявка — форма открыта, чтобы её изменить; null — заявки ещё не было */
  previous: SentApplication | null
  onSent: (sent: SentApplication) => void
}

/** Нет приглашения — форма заявки: сайт и пара слов о себе */
function ApplicationForm({ name, previous, onSent }: ApplicationFormProps) {
  const [site, setSite] = useState(previous?.site ?? '')
  const [note, setNote] = useState(previous?.note ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (site.trim().length < SITE_MIN_LENGTH) {
      setError('Укажите адрес сайта — хотя бы 3 знака.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const sent = await submitApplication(site, note)
      onSent({ site: sent.requestSite, note: sent.requestNote })
    } catch (failure) {
      setError(refusalText(failure))
      setBusy(false)
    }
  }

  return (
    <>
      <h1>Сервис пока открыт по приглашениям</h1>
      <p className="muted">
        Вы вошли как {name}, но приглашения для этого аккаунта ещё нет. Оставьте заявку — владелец
        сервиса посмотрит её и откроет доступ.
      </p>
      <form className="stack text-left" noValidate onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor="application-site">Адрес вашего сайта</label>
          <input
            className={error ? 'input bad' : 'input'}
            id="application-site"
            placeholder="mebel-dom.example"
            maxLength={SITE_MAX_LENGTH}
            aria-describedby="application-site-hint"
            value={site}
            onChange={(event) => {
              setSite(event.target.value)
            }}
          />
          <span className="hint" id="application-site-hint">
            Сайт, на который хотите поставить чат.
          </span>
        </div>
        <div className="field">
          <label htmlFor="application-note">
            Пара слов о себе <span className="muted">— необязательно</span>
          </label>
          <textarea
            className="input"
            id="application-note"
            rows={3}
            maxLength={NOTE_MAX_LENGTH}
            placeholder="Например: магазин мебели, отвечаем клиентам втроём"
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
            }}
          />
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary large" type="submit" disabled={busy}>
          Оставить заявку
        </button>
      </form>
    </>
  )
}

/** Заявка подана — ждём решения владельца сервиса */
function ApplicationSent({ site, onEdit }: { site: string; onEdit: () => void }) {
  return (
    <>
      <h1>Заявка отправлена</h1>
      <div className="notice ok text-left" role="status">
        <span className="dot ok" />
        <div>
          <h3>Заявка у владельца сервиса</h3>
          <p>Сайт: {site}. Ответ придёт сообщением от служебного бота — обычно в течение дня.</p>
          <p>Эту страницу можно закрыть. Когда доступ откроют, просто войдите ещё раз.</p>
        </div>
      </div>
      <div>
        <button className="link-button" type="button" onClick={onEdit}>
          Изменить заявку
        </button>
      </div>
    </>
  )
}

/** Доступа ещё нет (макет docs/saas-platform/mockups/no-access.html) */
export function PendingPage() {
  const { state } = useSession()
  const me = state.status === 'ready' ? state.me : null
  const [sent, setSent] = useState<SentApplication | null>(
    me?.account.requestSite ? { site: me.account.requestSite, note: me.account.requestNote } : null,
  )
  const [editing, setEditing] = useState(false)
  const name = me ? accountName(me) : ''
  return (
    <CenteredCard>
      {sent === null || editing ? (
        <ApplicationForm
          name={name}
          previous={sent}
          onSent={(application) => {
            setSent(application)
            setEditing(false)
          }}
        />
      ) : (
        <ApplicationSent
          site={sent.site}
          onEdit={() => {
            setEditing(true)
          }}
        />
      )}
      <p className="caption">
        Вы вошли как {name}. <SignOutButton className="link-button" />
      </p>
    </CenteredCard>
  )
}
