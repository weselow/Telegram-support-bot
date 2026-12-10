import { useState, type SyntheticEvent } from 'react'

interface InviteFormProps {
  /** Пригласить; true — приглашение принято, поле можно очистить */
  onInvite: (username: string) => Promise<boolean>
}

export function InviteForm({ onInvite }: InviteFormProps) {
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault()
    setBusy(true)
    if (await onInvite(username)) {
      setUsername('')
    }
    setBusy(false)
  }

  return (
    <section className="card" aria-labelledby="invite-heading">
      <div className="card-head">
        <h2 id="invite-heading">Пригласить по имени в Telegram</h2>
      </div>
      <form className="toolbar" onSubmit={(event) => void submit(event)}>
        <input
          className="input"
          aria-label="Имя в Telegram"
          placeholder="@имя"
          autoComplete="off"
          maxLength={40}
          value={username}
          onChange={(event) => {
            setUsername(event.target.value)
          }}
        />
        <button className="btn primary" type="submit" disabled={busy || username.trim() === ''}>
          Пригласить
        </button>
      </form>
      <p className="caption invite-hint">
        Человек сможет войти сразу, заявка ему не понадобится. Если он уже входил и оставил заявку,
        доступ откроется сразу, а служебный бот сообщит ему об этом.
      </p>
    </section>
  )
}
