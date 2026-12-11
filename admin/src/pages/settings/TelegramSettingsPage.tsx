import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import {
  checkTelegramSettings,
  getTelegramSettings,
  replaceTelegramToken,
  newTelegramGroupCode,
  cancelTelegramGroupCode,
  type TelegramSettings,
} from '../../api/telegram-settings'
import { isBotToken } from '../wizard/bot-token'
import { GROUP_ERRORS } from '../wizard/group-errors'
import { checkWizardGroup } from '../../api/wizard'
import { plural } from '../ProjectsPage'
import '../../styles/telegram-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: TelegramSettings }
const TOKEN_ERRORS: Record<string, string> = {
  INVALID_TOKEN: 'Скопируйте токен целиком из @BotFather: номер бота, двоеточие и секрет.',
  TOKEN_REJECTED: 'Telegram не принял токен. Проверьте, что он скопирован целиком и не отозван.',
  TELEGRAM_UNAVAILABLE: 'Telegram сейчас не отвечает. Попробуйте ещё раз.',
  WEBHOOK_FAILED: 'Токен сохранён, но бот не запустился. Повторите проверку.',
  BOT_NOT_CONNECTED: 'Бот ещё не подключён. Откройте мастер настройки.',
}

function isNotFound(error: unknown) {
  return error instanceof ApiError && error.status === 404
}

function tokenError(error: unknown, username: string) {
  if (error instanceof ApiError) {
    if (error.code === 'OTHER_BOT')
      return `Это токен другого бота. Подойдёт только токен @${username}.`
    return TOKEN_ERRORS[error.code] ?? describeError(error)
  }
  return describeError(error)
}

function date(value: string | null) {
  return value
    ? new Date(value).toLocaleString('ru-RU', { dateStyle: 'long', timeStyle: 'short' })
    : 'неизвестно'
}

function TokenEditor({
  bot,
  projectId,
  onSaved,
  onLost,
}: {
  bot: NonNullable<TelegramSettings['bot']>
  projectId: string
  onSaved: (view: TelegramSettings) => void
  onLost: () => void
}) {
  const revoked = bot.status === 'TOKEN_REVOKED'
  const [editing, setEditing] = useState(false)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (busy) return
    if (!isBotToken(token)) {
      setError(TOKEN_ERRORS.INVALID_TOKEN ?? 'Проверьте токен.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const view = await replaceTelegramToken(projectId, token.trim())
      setToken('')
      setEditing(false)
      onSaved(view)
    } catch (failure) {
      if (isNotFound(failure)) onLost()
      else setError(tokenError(failure, bot.username))
    } finally {
      setBusy(false)
    }
  }
  if (!editing && !revoked)
    return (
      <button
        className="btn"
        type="button"
        onClick={() => {
          setEditing(true)
        }}
      >
        Заменить токен…
      </button>
    )
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      <div className="field">
        <label htmlFor="telegram-token">Новый токен бота</label>
        <input
          id="telegram-token"
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          value={token}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby="telegram-token-hint"
          onChange={(event) => {
            setToken(event.target.value)
            setError(null)
          }}
        />
        <span className="hint" id="telegram-token-hint">
          Подойдёт только токен этого же бота, @{bot.username}. Токен храним зашифрованным и никому
          не показываем.
        </span>
      </div>
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="btn primary" type="submit" disabled={busy || token.trim() === ''}>
          Проверить
        </button>
        {!revoked && (
          <button
            className="btn quiet"
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(false)
              setToken('')
              setError(null)
            }}
          >
            Отменить
          </button>
        )}
      </div>
      {busy && <p role="status">Проверяем токен в Telegram…</p>}
    </form>
  )
}

interface ViewProps {
  view: TelegramSettings
  projectId: string
}

function BotCard({
  view,
  projectId,
  onSaved,
  onLost,
}: ViewProps & {
  onSaved: (view: TelegramSettings) => void
  onLost: () => void
}) {
  const bot = view.bot
  if (!bot)
    return (
      <section className="card">
        <h2>Бот не подключён</h2>
        <Link to={`/projects/${projectId}/setup/bot`}>Подключить бота</Link>
      </section>
    )
  return (
    <section className="card stack" aria-labelledby="telegram-bot-heading">
      <h2 id="telegram-bot-heading">Бот</h2>
      {bot.status === 'TOKEN_REVOKED' && (
        <div className="notice bad" role="alert">
          <div>
            <h3>Telegram не принимает токен бота — обращения не доходят до группы</h3>
            <p>
              Сообщения посетителей мы сохраняем — они уйдут в группу, как только бот заработает.
            </p>
            <p>
              В Telegram откройте @BotFather → /mybots → @{bot.username} → «API Token», скопируйте
              токен и вставьте его ниже.
            </p>
          </div>
        </div>
      )}
      <dl className="props">
        <dt>Имя</dt>
        <dd>{bot.name ?? 'не указано'}</dd>
        <dt>Адрес</dt>
        <dd>@{bot.username}</dd>
        <dt>Состояние</dt>
        <dd>
          {bot.status === 'TOKEN_REVOKED'
            ? `Telegram не принимает токен с ${date(bot.statusChangedAt)}`
            : 'работает, токен действует'}
        </dd>
        <dt>Подключён</dt>
        <dd>{date(bot.connectedAt)}</dd>
      </dl>
      <div>
        <TokenEditor bot={bot} projectId={projectId} onSaved={onSaved} onLost={onLost} />
      </div>
      <p className="caption">
        Имя, описание и картинку бота меняют в Telegram у @BotFather: /mybots → @{bot.username} →
        «Edit Bot». Здесь они обновятся сами.
      </p>
    </section>
  )
}

const RIGHTS = {
  ok: 'администратор, управление темами включено',
  'not-admin': 'обычный участник, тем заводить не может',
  'no-topics-right': 'управление темами недоступно',
  'not-in-group': 'неизвестно — бот не в группе',
}

function GroupProblem({ view, projectId }: ViewProps) {
  const rights = view.group?.rights
  if (view.bot?.status === 'TOKEN_REVOKED') return null
  if (rights === 'ok')
    return view.bot?.status === 'GROUP_LOST' ? (
      <p className="notice">
        Бот снова видит группу. Нажмите «Проверить связь», чтобы обновить состояние.
      </p>
    ) : null
  const noRights = rights === 'not-admin' || rights === 'no-topics-right'
  if (!noRights && view.bot?.status !== 'GROUP_LOST' && rights !== 'not-in-group') return null
  return (
    <div className="notice bad" role="alert">
      <div>
        <h3>
          {noRights
            ? 'Бот больше не администратор в группе — обращения не доходят'
            : 'Бот больше не видит группу — обращения некуда доставлять'}
        </h3>
        <p>
          Сообщения посетителей сохранены. Добавьте бота администратором с правом «Управление
          темами», убедитесь, что в группе включены темы, и нажмите «Проверить связь».
        </p>
        <Link to={`/projects/${projectId}/logs`}>Открыть журнал</Link>
      </div>
    </div>
  )
}

function groupState(view: TelegramSettings) {
  if (view.bot?.status === 'TOKEN_REVOKED') return 'не можем проверить, пока не работает бот'
  if (view.group?.rights === 'ok') return `на связи, проверено ${date(view.group.checkedAt)}`
  if (view.group?.rights == null) return 'не можем проверить связь'
  const problem = view.group.rights === 'not-in-group' ? 'бот не видит группу' : 'у бота нет прав'
  return view.bot?.status !== 'ACTIVE' && view.bot?.statusChangedAt
    ? `${problem} с ${date(view.bot.statusChangedAt)}`
    : problem
}

function GroupCard({
  view,
  projectId,
  busy,
  onCheck,
  onRelink,
}: ViewProps & { busy: boolean; onCheck: () => void; onRelink: () => void }) {
  const group = view.group
  if (!group)
    return (
      <section className="card">
        <h2>Группа не привязана</h2>
        <Link to={`/projects/${projectId}/setup/group`}>Привязать группу</Link>
      </section>
    )
  const person = group.linkedBy
  return (
    <section className="card stack" aria-labelledby="telegram-group-heading">
      <h2 id="telegram-group-heading">Группа</h2>
      <GroupProblem view={view} projectId={projectId} />
      <dl className="props">
        <dt>Название</dt>
        <dd>{group.title ?? 'неизвестно'}</dd>
        <dt>Состояние</dt>
        <dd>{groupState(view)}</dd>
        <dt>Права бота</dt>
        <dd>{group.rights ? RIGHTS[group.rights] : 'не можем проверить права бота'}</dd>
        <dt>Привязана</dt>
        <dd>{date(group.linkedAt)}</dd>
        {person && (
          <>
            <dt>Кто привязал</dt>
            <dd>
              {person.name}
              {person.username ? ` (@${person.username})` : ''}
            </dd>
          </>
        )}
      </dl>
      <div>
        <button className="btn" type="button" disabled={busy} onClick={onCheck}>
          Проверить связь
        </button>
        {!view.relink && (
          <button
            className="btn"
            type="button"
            disabled={busy || view.bot?.status === 'TOKEN_REVOKED'}
            onClick={onRelink}
          >
            Привязать другую группу…
          </button>
        )}
        {view.bot?.status === 'TOKEN_REVOKED' && <p className="caption">Сначала замените токен</p>}
      </div>
      {busy && <p role="status">Проверяем связь с Telegram…</p>}
    </section>
  )
}

function RelinkPanel({
  view,
  busy,
  onNewCode,
  onCancel,
  onRetry,
}: {
  view: TelegramSettings
  busy: boolean
  onNewCode: () => void
  onCancel: () => void
  onRetry: () => void
}) {
  const [now, setNow] = useState(Date.now)
  const [copyError, setCopyError] = useState<string | null>(null)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(timer)
    }
  }, [])
  const relink = view.relink
  if (!relink) return null
  const remaining = relink.expiresAt ? new Date(relink.expiresAt).getTime() - now : 0
  const minutes = Math.ceil(remaining / 60_000)
  const refusal = relink.error ? GROUP_ERRORS[relink.error] : null
  const command = `/connect ${relink.code}`
  return (
    <section className="card stack" aria-labelledby="relink-heading">
      <h2 id="relink-heading">Привязать другую группу</h2>
      <ol>
        <li>Создайте группу в Telegram или возьмите готовую. Включите в ней темы.</li>
        <li>Добавьте @{view.bot?.username} администратором с правом «Управление темами».</li>
        <li>Сами, со своего аккаунта Telegram, отправьте в новую группу команду:</li>
      </ol>
      {remaining <= 0 ? (
        <>
          <p>Код устарел. Получите новый и отправьте его в группу.</p>
          <button
            className="btn primary"
            type="button"
            disabled={busy || view.bot?.status === 'TOKEN_REVOKED'}
            onClick={onNewCode}
          >
            Получить новый код
          </button>
        </>
      ) : (
        <>
          <div className="row">
            <code>{command}</code>
            <button
              className="btn"
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(command).then(
                  () => {
                    setCopyError(null)
                  },
                  () => {
                    setCopyError(
                      'Не удалось скопировать команду. Выделите и скопируйте её вручную.'
                    )
                  }
                )
              }}
            >
              Скопировать
            </button>
          </div>
          <p className="caption">
            Код действует ещё {minutes} {plural(minutes, 'минуту', 'минуты', 'минут')}.
          </p>
          <p role="status">Ждём команду с кодом</p>
        </>
      )}
      {refusal && (
        <div className="notice bad" role="alert">
          <div>
            <h3>{refusal.title}</h3>
            <p>{refusal.why}</p>
            <p>{refusal.action}</p>
            <button
              className="btn"
              type="button"
              disabled={busy || remaining <= 0 || view.bot?.status === 'TOKEN_REVOKED'}
              onClick={onRetry}
            >
              Проверить снова
            </button>
          </div>
        </div>
      )}
      {copyError && <p role="alert">{copyError}</p>}
      <div className="notice">
        <div>
          <h3>Что изменится</h3>
          <p>
            Старые темы останутся в прежней группе. При следующем сообщении посетителя появится тема
            в новой группе; посетитель из Telegram получит приветствие заново. Старые напоминания и
            автозакрытие будут отменены.
          </p>
        </div>
      </div>
      <button className="btn quiet" type="button" disabled={busy} onClick={onCancel}>
        Отменить — оставить прежнюю группу
      </button>
    </section>
  )
}

function TelegramEditor({
  initial,
  projectId,
  onLost,
}: {
  initial: TelegramSettings
  projectId: string
  onLost: () => void
}) {
  const [view, setView] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef({ view, onLost })
  useEffect(() => {
    latest.current = { view, onLost }
  })
  const expiresAt = view.relink?.expiresAt ? new Date(view.relink.expiresAt).getTime() : 0
  const pending = Boolean(view.group && view.relink)
  const polling = useRef(0)
  useEffect(() => {
    if (!pending || expiresAt <= Date.now()) return
    const controller = new AbortController()
    const generation = ++polling.current
    let inFlight = false
    const timer = window.setInterval(() => {
      if (Date.now() >= expiresAt) {
        stop()
        return
      }
      if (inFlight || busy) return
      inFlight = true
      void getTelegramSettings(projectId, controller.signal)
        .then(
          (next) => {
            if (controller.signal.aborted || generation !== polling.current) return
            const previous = latest.current.view
            if (
              !next.relink &&
              next.group?.linkedAt &&
              previous.group?.linkedAt &&
              new Date(next.group.linkedAt) > new Date(previous.group.linkedAt)
            ) {
              setNotice(`Группа «${next.group.title ?? 'поддержки'}» привязана`)
            }
            setView(next)
            setError(null)
          },
          (failure: unknown) => {
            if (controller.signal.aborted || generation !== polling.current) return
            if (isNotFound(failure)) latest.current.onLost()
            else setError(describeError(failure))
          }
        )
        .finally(() => {
          inFlight = false
        })
    }, 3000)
    function stop() {
      controller.abort()
      window.clearInterval(timer)
    }
    const expiryTimer = window.setTimeout(stop, expiresAt - Date.now())
    return () => {
      stop()
      window.clearTimeout(expiryTimer)
    }
  }, [projectId, pending, busy, expiresAt])

  async function changeGroup(action: 'issue' | 'cancel' | 'retry') {
    if (busy) return
    ++polling.current
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      let saved: TelegramSettings
      if (action === 'retry') {
        await checkWizardGroup(Number(projectId))
        saved = await getTelegramSettings(projectId, new AbortController().signal)
      } else
        saved = await (action === 'cancel'
          ? cancelTelegramGroupCode(projectId)
          : newTelegramGroupCode(projectId))
      if (
        action === 'retry' &&
        !saved.relink &&
        saved.group?.linkedAt &&
        saved.group.linkedAt !== view.group?.linkedAt
      ) {
        setNotice(`Группа «${saved.group.title ?? 'поддержки'}» привязана`)
      }
      setView(saved)
    } catch (failure) {
      if (isNotFound(failure)) onLost()
      else setError(describeError(failure))
    } finally {
      setBusy(false)
    }
  }
  async function check() {
    if (busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const checked = await checkTelegramSettings(projectId)
      setView(checked)
      setNotice(
        checked.group?.rights == null
          ? 'Не можем проверить связь. Попробуйте ещё раз позже.'
          : 'Связь проверена'
      )
    } catch (failure) {
      if (isNotFound(failure)) onLost()
      else setError(describeError(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="telegram-settings stack">
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="notice bad" role="alert">
          {error}
        </p>
      )}
      <BotCard
        view={view}
        projectId={projectId}
        onLost={onLost}
        onSaved={(saved) => {
          setView(saved)
          setNotice('Токен заменён')
          setError(null)
        }}
      />
      {view.bot && (
        <GroupCard
          view={view}
          projectId={projectId}
          busy={busy}
          onCheck={() => {
            void check()
          }}
          onRelink={() => {
            void changeGroup('issue')
          }}
        />
      )}
      {view.group && view.relink && (
        <RelinkPanel
          view={view}
          busy={busy}
          onNewCode={() => {
            void changeGroup('issue')
          }}
          onCancel={() => {
            void changeGroup('cancel')
          }}
          onRetry={() => {
            void changeGroup('retry')
          }}
        />
      )}
    </div>
  )
}

/** Вкладка Telegram: просмотр, проверка связи и новый токен того же бота. */
export function TelegramSettingsPage() {
  const projectId = useParams().projectId ?? ''
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    getTelegramSettings(projectId, controller.signal).then(
      (view) => {
        if (!controller.signal.aborted) setState({ status: 'ready', view })
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState(
            isNotFound(error)
              ? { status: 'not-found' }
              : { status: 'error', message: describeError(error) }
          )
      }
    )
    return () => {
      controller.abort()
    }
  }, [projectId, attempt])
  if (state.status === 'ready')
    return (
      <TelegramEditor
        key={projectId}
        projectId={projectId}
        initial={state.view}
        onLost={() => {
          setState({ status: 'not-found' })
        }}
      />
    )
  if (state.status === 'loading') return <p role="status">Загружаем настройки Telegram…</p>
  if (state.status === 'not-found')
    return (
      <p className="notice bad" role="alert">
        Проект не найден: его нет или он принадлежит другому аккаунту.
      </p>
    )
  return (
    <div className="notice bad stack" role="alert">
      <p>Не удалось загрузить настройки Telegram. {state.message}</p>
      <div>
        <button
          className="btn"
          type="button"
          onClick={() => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          }}
        >
          Повторить
        </button>
      </div>
    </div>
  )
}
