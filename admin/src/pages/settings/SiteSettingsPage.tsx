import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { useNavigate, useParams } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { getSiteSettings, saveSiteSettings, type SiteSettings } from '../../api/site-settings'
import { DeleteProjectPanel } from '../DeleteProjectPanel'
import { isSiteAddress } from '../wizard/site-address'
import {
  DOMAINS_MAX,
  NAME_ERROR,
  NAME_MAX_LENGTH,
  SERVER_INVALID_DOMAIN_LINES,
  addressErrorLines,
  changeText,
  domainSignalText,
  draftOf,
  isSameDraft,
  nameProblem,
  siteFormOf,
  siteHostOf,
  snippetLine,
  type SiteDraft,
} from './site-form'
import '../../styles/site-settings.css'

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'error'; message: string }
  | { status: 'ready'; view: SiteSettings }

/** Состояния, которые показывает экран проблемы загрузки: всё, кроме «готово» */
type LoadProblemState = Exclude<LoadState, { status: 'ready' }>

type SaveState =
  | { status: 'idle' | 'saving' }
  | { status: 'saved'; text: string }
  | { status: 'error'; message: string }

/** Отказ сервера по полям формы: 400 с кодом формы сайта; null — поле не при чём */
interface Refusal {
  name: string | null
  domains: string[] | null
}

const NO_REFUSAL: Refusal = { name: null, domains: null }

const DOMAINS_LABEL = 'Домены, на которых работает чат'

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function refusalOf(error: unknown): Refusal {
  if (error instanceof ApiError && error.status === 400) {
    if (error.code === 'INVALID_NAME') {
      return { name: NAME_ERROR, domains: null }
    }
    if (error.code === 'INVALID_DOMAIN') {
      return { name: null, domains: [...SERVER_INVALID_DOMAIN_LINES] }
    }
  }
  return NO_REFUSAL
}

function SaveNotice({ save }: { save: SaveState }) {
  if (save.status === 'saved') {
    return (
      <div className="notice ok" role="status">
        <span className="dot ok" aria-hidden="true" />
        <div>
          <h3>Сохранено</h3>
          <p>{save.text}</p>
        </div>
      </div>
    )
  }
  if (save.status === 'error') {
    return (
      <div className="notice bad" role="alert">
        <span className="dot bad" aria-hidden="true" />
        <p>Не удалось сохранить. {save.message}</p>
      </div>
    )
  }
  return null
}

/** Несколько строк ошибки у поля; id — для aria-describedby поля */
function FieldAlert({ id, lines }: { id: string; lines: readonly string[] }) {
  return (
    <div className="field-error" id={id} role="alert">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  )
}

interface NameFieldProps {
  value: string
  error: string | null
  onChange: (value: string) => void
}

function NameField({ value, error, onChange }: NameFieldProps) {
  return (
    <div className="field">
      <label htmlFor="project-name">Название проекта</label>
      <input
        id="project-name"
        className={error === null ? 'input' : 'input bad'}
        maxLength={NAME_MAX_LENGTH}
        aria-invalid={error === null ? undefined : 'true'}
        aria-describedby={error === null ? 'project-name-hint' : 'project-name-error project-name-hint'}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
      {error !== null && <FieldAlert id="project-name-error" lines={[error]} />}
      <span className="hint" id="project-name-hint">
        Видите только вы и ваши сотрудники — в кабинете и в списке проектов.
      </span>
    </div>
  )
}

interface DomainRowProps {
  domain: string
  lastSeenAt: string | null
  /** Других доменов не осталось — этот убрать нельзя */
  last: boolean
  disabled: boolean
  onRemove: () => void
}

function DomainRow({ domain, lastSeenAt, last, disabled, onRemove }: DomainRowProps) {
  return (
    <li>
      <span className={lastSeenAt === null ? 'dot wait' : 'dot ok'} aria-hidden="true" />
      <div>
        <div>{domain}</div>
        <div className="caption">{domainSignalText(lastSeenAt)}</div>
      </div>
      <button
        className="btn small"
        type="button"
        aria-label={`Убрать домен ${domain}`}
        disabled={last || disabled}
        aria-describedby={last ? 'last-domain-hint' : undefined}
        onClick={onRemove}
      >
        Убрать
      </button>
    </li>
  )
}

interface AddLineProps {
  value: string
  /** Введённый адрес не прошёл проверку */
  invalid: boolean
  describedBy: string
  disabled: boolean
  onChange: (value: string) => void
  onAdd: () => void
}

/** Строка добавления домена; Enter в поле добавляет домен, а не сохраняет форму */
function AddLine({ value, invalid, describedBy, disabled, onChange, onAdd }: AddLineProps) {
  return (
    <div className="add-line">
      <input
        id="new-domain"
        className={invalid ? 'input bad' : 'input'}
        placeholder="например, shop.mebel-dom.example"
        autoComplete="url"
        maxLength={300}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          // Иначе Enter отправит форму и сохранит всё
          if (event.key === 'Enter') {
            event.preventDefault()
            onAdd()
          }
        }}
      />
      <button className="btn" type="button" disabled={disabled} onClick={onAdd}>
        Добавить домен
      </button>
    </div>
  )
}

function SnippetCard({ view }: { view: SiteSettings }) {
  const line = snippetLine(view)
  return (
    <section className="card" aria-labelledby="snippet-h">
      <div className="card-head">
        <h2 id="snippet-h">Код для вставки на сайт</h2>
      </div>
      <div className="stack">
        <p className="muted">
          Эта строка показывает чат на сайте. Она одна для всех доменов из списка выше. Вставьте её на каждую
          страницу перед закрывающим тегом &lt;/body&gt; — или передайте тому, кто ведёт ваш сайт.
        </p>
        <pre className="code-block">{line}</pre>
        <div className="row">
          <button
            className="btn primary small"
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(line)
            }}
          >
            Скопировать
          </button>
          <span className="caption">Виджет обновляется сам — менять код после обновлений не нужно.</span>
        </div>
      </div>
    </section>
  )
}

interface EditorProps {
  projectId: string
  initial: SiteSettings
  onProjectLost: () => void
}

/** Форма вкладки; «Отменить» возвращает последнее сохранённое */
function SiteEditor({ projectId, initial, onProjectLost }: EditorProps) {
  const [view, setView] = useState<SiteSettings>(initial)
  const [draft, setDraft] = useState<SiteDraft>(draftOf(initial))
  const [save, setSave] = useState<SaveState>({ status: 'idle' })
  const [nameError, setNameError] = useState<string | null>(null)
  /** Сервер не принял один из адресов списка (400 INVALID_DOMAIN) */
  const [domainRefusal, setDomainRefusal] = useState<string[] | null>(null)
  /** Адрес, который не прошёл проверку у поля добавления */
  const [badAdd, setBadAdd] = useState<string | null>(null)
  const [newDomain, setNewDomain] = useState('')
  const busy = save.status === 'saving'
  const changed = !isSameDraft(draft, draftOf(view))
  const full = draft.domains.length >= DOMAINS_MAX
  const addError = badAdd === null ? null : addressErrorLines(badAdd)
  // Что читать экранному диктору у поля добавления: ошибки, затем общая подсказка
  const addDescribedBy = [
    addError !== null ? 'domain-add-error' : null,
    domainRefusal !== null ? 'domain-error' : null,
    'domains-hint',
  ]
    .filter((id) => id !== null)
    .join(' ')

  const lastSeenOf = (domain: string) =>
    view.domains.find((entry) => entry.domain === domain)?.lastSeenAt ?? null

  const change = (patch: Partial<SiteDraft>) => {
    setDraft((current) => ({ ...current, ...patch }))
    if (!busy) {
      setSave({ status: 'idle' })
    }
  }

  /** Показать сохранённое состояние: черновик из вида, без ошибок и начатого ввода */
  const showSaved = (next: SiteSettings) => {
    setView(next)
    setDraft(draftOf(next))
    setNewDomain('')
    setBadAdd(null)
    setNameError(null)
    setDomainRefusal(null)
  }

  const changeDomains = (domains: string[]) => {
    change({ domains })
    setDomainRefusal(null)
  }

  const addDomain = () => {
    if (newDomain.trim() === '') {
      return
    }
    if (!isSiteAddress(newDomain)) {
      setBadAdd(newDomain.trim())
      return
    }
    changeDomains([...draft.domains, siteHostOf(newDomain)])
    setNewDomain('')
  }

  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    if (busy || !changed) {
      return
    }
    const problem = nameProblem(draft.name)
    if (problem !== null) {
      setNameError(problem)
      return
    }
    const before = draftOf(view)
    setSave({ status: 'saving' })
    saveSiteSettings(projectId, siteFormOf(draft)).then(
      (next) => {
        showSaved(next)
        setSave({ status: 'saved', text: changeText(before, draftOf(next)) })
      },
      (error: unknown) => {
        if (isNotFound(error)) {
          onProjectLost()
          return
        }
        const refusal = refusalOf(error)
        setNameError(refusal.name)
        setDomainRefusal(refusal.domains)
        const refused = refusal.name !== null || refusal.domains !== null
        setSave(refused ? { status: 'idle' } : { status: 'error', message: describeError(error) })
      },
    )
  }

  return (
    <div className="stack">
      <form className="stack" onSubmit={submit} noValidate>
        <SaveNotice save={save} />
        <section className="card" aria-labelledby="site-h">
          <div className="card-head">
            <h2 id="site-h">Проект и сайт</h2>
          </div>
          <div className="form">
            <NameField
              value={draft.name}
              error={nameError}
              onChange={(name) => {
                change({ name })
                setNameError(null)
              }}
            />

            <div className="field">
              {full ? (
                <span className="field-label">{DOMAINS_LABEL}</span>
              ) : (
                <label htmlFor="new-domain">{DOMAINS_LABEL}</label>
              )}
              <ul className="domains" aria-label="Домены проекта">
                {draft.domains.map((domain, at) => (
                  <DomainRow
                    key={at}
                    domain={domain}
                    lastSeenAt={lastSeenOf(domain)}
                    last={draft.domains.length === 1}
                    disabled={busy}
                    onRemove={() => {
                      changeDomains(draft.domains.filter((_, index) => index !== at))
                    }}
                  />
                ))}
              </ul>
              {full ? (
                <span className="hint">Больше {String(DOMAINS_MAX)} доменов на одном проекте не бывает.</span>
              ) : (
                <AddLine
                  value={newDomain}
                  invalid={badAdd !== null}
                  describedBy={addDescribedBy}
                  disabled={busy || newDomain.trim() === ''}
                  onChange={(value) => {
                    setNewDomain(value)
                    setBadAdd(null)
                  }}
                  onAdd={addDomain}
                />
              )}
              {addError !== null && <FieldAlert id="domain-add-error" lines={addError} />}
              {domainRefusal !== null && <FieldAlert id="domain-error" lines={domainRefusal} />}
              {draft.domains.length === 1 && (
                <span className="hint" id="last-domain-hint">
                  Последний домен убрать нельзя: чат должен открываться хотя бы на одном сайте.
                </span>
              )}
              <span className="hint" id="domains-hint">
                Поддомены разрешаются сами: mebel-dom.example открывает и shop.mebel-dom.example. Другой сайт
                добавьте отдельной строкой. Адрес русскими буквами (например, мебель-дом.example) вводите как есть —
                мы сами приведём его к нужному виду.
              </span>
            </div>

            <div className="form-foot">
              <button className="btn primary" type="submit" disabled={busy || !changed}>
                {busy ? 'Сохраняем…' : 'Сохранить'}
              </button>
              <button
                className="btn quiet"
                type="button"
                disabled={busy || !changed}
                onClick={() => {
                  showSaved(view)
                  setSave({ status: 'idle' })
                }}
              >
                Отменить
              </button>
            </div>
          </div>
        </section>
      </form>

      <SnippetCard view={view} />
      <DeleteSection view={view} />
    </div>
  )
}

interface DeleteSectionProps {
  view: SiteSettings
}

/** «Удалить проект» и подтверждение удаления; после удаления — к списку проектов */
function DeleteSection({ view }: DeleteSectionProps) {
  const navigate = useNavigate()
  const [asking, setAsking] = useState(false)
  const askButton = useRef<HTMLButtonElement | null>(null)
  // Фокус возвращается кнопке, когда панель закрылась и кнопка снова на экране
  const wasAsking = useRef(false)
  useEffect(() => {
    if (wasAsking.current && !asking) {
      askButton.current?.focus()
    }
    wasAsking.current = asking
  })

  const { project } = view
  const bot = project.connection ? `бот @${project.connection.botUsername}` : 'бот'
  return (
    <section className="card" aria-labelledby="delete-project-h">
      <div className="card-head">
        <h2 id="delete-project-h">Удалить проект</h2>
      </div>
      {asking ? (
        <DeleteProjectPanel
          project={project}
          onDeleted={() => {
            void navigate('/projects', { replace: true })
          }}
          onCancel={() => {
            setAsking(false)
          }}
        />
      ) : (
        <div className="stack site-narrow">
          <p>
            Вместе с проектом удалятся: вся переписка с посетителями, список лидов, журнал и настройки на всех
            вкладках. Чат на сайте перестанет открываться.
          </p>
          <p className="muted">
            Останется у вас: {bot} и группа поддержки в Telegram со всеми темами — их мы не трогаем. Код с сайта
            нужно будет убрать самим.
          </p>
          {view.deletable ? (
            <div>
              <button
                ref={askButton}
                className="btn danger"
                type="button"
                onClick={() => {
                  setAsking(true)
                }}
              >
                Удалить проект…
              </button>
            </div>
          ) : (
            <p className="muted">Этот проект удалить нельзя: через него работают сайты, подключённые до кабинета.</p>
          )}
        </div>
      )}
    </section>
  )
}

function LoadProblem({ state, onRetry }: { state: LoadProblemState; onRetry: () => void }) {
  if (state.status === 'loading') {
    return (
      <p className="muted" role="status">
        Загружаем настройки сайта…
      </p>
    )
  }
  if (state.status === 'not-found') {
    return (
      <div className="notice bad" role="alert">
        <span className="dot bad" aria-hidden="true" />
        <p>Проект не найден: его нет или он принадлежит другому аккаунту.</p>
      </div>
    )
  }
  return (
    <div className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div className="stack">
        <p>Не удалось загрузить настройки сайта. {state.message}</p>
        <div>
          <button className="btn small" type="button" onClick={onRetry}>
            Повторить
          </button>
        </div>
      </div>
    </div>
  )
}

/** Настройки → Сайт: название, домены, строка вставки и удаление проекта */
export function SiteSettingsPage() {
  const projectId = useParams().projectId ?? ''
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getSiteSettings(projectId, controller.signal).then(
      (view) => {
        setState({ status: 'ready', view })
      },
      (error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        setState(isNotFound(error) ? { status: 'not-found' } : { status: 'error', message: describeError(error) })
      },
    )
    return () => {
      controller.abort()
    }
  }, [projectId, attempt])

  if (state.status === 'ready') {
    return (
      <SiteEditor
        key={projectId}
        projectId={projectId}
        initial={state.view}
        onProjectLost={() => {
          setState({ status: 'not-found' })
        }}
      />
    )
  }
  return (
    <LoadProblem
      state={state}
      onRetry={() => {
        setState({ status: 'loading' })
        setAttempt((value) => value + 1)
      }}
    />
  )
}
