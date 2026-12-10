import { useState } from 'react'
import { describeError } from '../api/client'
import { useSession } from './session-context'

/** Кнопка «Выйти»; если сервер не ответил, причина видна рядом */
export function SignOutButton({ className = 'btn quiet small' }: { className?: string }) {
  const { signOut } = useSession()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const handleClick = async () => {
    setBusy(true)
    setError(null)
    try {
      await signOut()
    } catch (failure) {
      setError(describeError(failure))
      setBusy(false)
    }
  }

  return (
    <>
      <button className={className} type="button" disabled={busy} onClick={() => void handleClick()}>
        Выйти
      </button>
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
