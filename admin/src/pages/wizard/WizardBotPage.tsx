import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { Link } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { saveWizardBot, type Wizard } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'
import { isBotToken } from './bot-token'
import './wizard.css'

/** Отказ шага: заголовок, что случилось и что сделать */
interface Refusal {
  title: string
  text: string
  todo?: ReactNode
  /** Отказ из-за самого токена — поле подсвечивается */
  badToken: boolean
}

const BOT_FATHER_NEWBOT = (
  <>
    заведите для этого сайта нового бота — отправьте @BotFather команду <code className="token-input">/newbot</code>{' '}
    и вставьте сюда его токен.
  </>
)

const REFUSALS: Record<string, Refusal> = {
  INVALID_TOKEN: {
    title: 'Это не похоже на токен',
    text: 'Токен выглядит так: цифры, двоеточие и длинный набор букв и цифр — 123456789:AAH… Возможно, вы вставили адрес бота. Без токена мы не сможем подключить бота.',
    todo: 'откройте переписку с @BotFather, найдите сообщение со словами «Use this token» и скопируйте строку под ними целиком.',
    badToken: true,
  },
  TOKEN_REJECTED: {
    title: 'Telegram не принял этот токен',
    text: 'Возможно, токен скопирован не целиком или его отозвали — старый токен перестаёт работать, как только у @BotFather запросили новый. С таким токеном бот не сможет ни получать, ни отправлять сообщения.',
    todo: (
      <>
        в @BotFather отправьте <code className="token-input">/mybots</code> → выберите бота → «API Token»,
        скопируйте строку целиком и вставьте заново.
      </>
    ),
    badToken: true,
  },
  BOT_TAKEN: {
    title: 'Этот бот уже подключён к другому проекту',
    text: 'Один бот обслуживает только один сайт, иначе разговоры с разных сайтов перемешаются.',
    todo: BOT_FATHER_NEWBOT,
    badToken: true,
  },
  TELEGRAM_UNAVAILABLE: {
    title: 'Telegram не ответил',
    text: 'Мы спросили Telegram о боте дважды, но ответа не дождались. Обычно это ненадолго.',
    todo: 'подождите минуту и нажмите «Проверить» ещё раз.',
    badToken: false,
  },
  WEBHOOK_FAILED: {
    title: 'Бот найден, но подключить его не вышло',
    text: 'Токен сохранён, но Telegram не принял адрес, на который бот будет присылать сообщения. Без этого сообщения с сайта не дойдут до группы.',
    todo: 'подождите минуту и нажмите «Проверить» ещё раз.',
    badToken: false,
  },
}

function refusalOf(error: unknown): Refusal {
  const known = error instanceof ApiError ? REFUSALS[error.code] : undefined
  return known ?? { title: 'Не получилось подключить бота', text: describeError(error), badToken: false }
}

/** Состояние формы токена и её отправка */
function useBotForm(wizard: Wizard | null, onSaved: (wizard: Wizard) => void) {
  const [editing, setEditing] = useState(!wizard?.steps.bot)
  const [token, setToken] = useState('')
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault()
    if (!wizard) {
      return
    }
    if (!isBotToken(token)) {
      setRefusal(REFUSALS.INVALID_TOKEN ?? null)
      return
    }
    setRefusal(null)
    setChecking(true)
    try {
      onSaved(await saveWizardBot(wizard.projectId, token.trim()))
      setToken('')
      setEditing(false)
    } catch (error) {
      setRefusal(refusalOf(error))
    } finally {
      setChecking(false)
    }
  }
  const change = (value: string) => {
    setToken(value)
    setRefusal(null)
  }
  const done = !editing && wizard?.steps.bot === true && wizard.bot !== null
  return { token, change, checking, refusal, submit, done, edit: () => { setEditing(true) } }
}

interface TokenFieldProps {
  token: string
  checking: boolean
  bad: boolean
  onChange: (value: string) => void
}

function TokenField({ token, checking, bad, onChange }: TokenFieldProps) {
  return (
    <div className="field token-field">
      <label htmlFor="bot-token">Токен бота</label>
      <div className="row token-row">
        <input
          id="bot-token"
          className={bad ? 'input token-input bad' : 'input token-input'}
          placeholder="123456789:AAH…"
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          readOnly={checking}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? 'bot-refusal' : undefined}
          value={token}
          onChange={(event) => {
            onChange(event.target.value)
          }}
        />
        <button className={checking ? 'btn' : 'btn primary'} type="submit" disabled={checking || token.trim() === ''}>
          Проверить
        </button>
      </div>
      <span className="hint">
        Токен храним зашифрованным и никому не показываем. Он нужен, чтобы бот работал от вашего имени.
      </span>
    </div>
  )
}

/** Как завести бота у @BotFather и куда вставить токен (макет wizard-2-bot.html) */
function BotInstructions({ field }: { field: ReactNode }) {
  return (
    <section className="card">
      <ol className="todo">
        <li>
          <div>
            <p className="medium">Откройте в Telegram бота @BotFather.</p>
            <p className="muted">
              Это служебный бот самого Telegram: через него создают всех ботов. Найдите его поиском по
              имени — у настоящего рядом синяя галочка.
            </p>
          </div>
        </li>
        <li>
          <p>
            <span className="medium">Отправьте ему команду</span> <code className="token-input">/newbot</code>
          </p>
        </li>
        <li>
          <div>
            <p className="medium">Придумайте имя и адрес бота.</p>
            <p className="muted">
              Имя — любое, например «Поддержка Мебель Дом». Адрес — латинскими буквами и обязательно
              кончается на bot: mebel_dom_support_bot.
            </p>
          </div>
        </li>
        <li>
          <div>
            <p className="medium">Скопируйте токен и вставьте сюда.</p>
            <p className="muted">Токен — длинная строка вида 123456789:AAH…, @BotFather пришлёт её в ответном сообщении.</p>
            {field}
          </div>
        </li>
      </ol>
    </section>
  )
}

function RefusalNotice({ refusal }: { refusal: Refusal }) {
  return (
    <div id="bot-refusal" className="notice bad" role="alert">
      <span className="dot bad" aria-hidden="true" />
      <div>
        <h3>{refusal.title}</h3>
        <p>{refusal.text}</p>
        {refusal.todo !== undefined && (
          <p>
            <span className="medium">Что сделать:</span> {refusal.todo}
          </p>
        )}
      </div>
    </div>
  )
}

function DoneNotice({ wizard, onChangeBot }: { wizard: Wizard; onChangeBot: () => void }) {
  const bot = wizard.bot
  return (
    <div className="notice ok" role="status">
      <span className="dot ok" aria-hidden="true" />
      <div>
        <h3>Бот @{bot?.username} найден и подключён</h3>
        <p>
          {bot?.name ? `Имя бота — «${bot.name}». ` : ''}Токен сохранён в зашифрованном виде.
        </p>
        <p>
          <button className="btn quiet small" type="button" onClick={onChangeBot}>
            Подключить другого бота
          </button>
        </p>
      </div>
    </div>
  )
}

function CheckingNotice() {
  return (
    <div className="notice info" role="status">
      <span className="pulse" aria-hidden="true" />
      <div>
        <h3>Проверяем токен в Telegram</h3>
        <p>Спрашиваем у Telegram, что это за бот. Обычно это занимает пару секунд.</p>
      </div>
    </div>
  )
}

function WizardBotFoot({ projectId, done }: { projectId: number | undefined; done: boolean }) {
  const base = `/projects/${String(projectId)}/setup`
  return (
    <div className="wizard-foot">
      <Link className="btn quiet" to={`${base}/site`}>
        ← Назад, к сайту
      </Link>
      {done ? (
        <Link className="btn primary" to={`${base}/group`}>
          Дальше: группа →
        </Link>
      ) : (
        <button className="btn" type="button" disabled>
          Дальше
        </button>
      )}
    </div>
  )
}

/** Шаг 2 мастера: свой бот проекта по токену от @BotFather (макет wizard-2-bot.html) */
export function WizardBotPage() {
  const { wizard, onSaved } = useWizard()
  const form = useBotForm(wizard, onSaved)
  const field = (
    <TokenField
      token={form.token}
      checking={form.checking}
      bad={form.refusal?.badToken ?? false}
      onChange={form.change}
    />
  )
  return (
    <form className="stack" noValidate onSubmit={(event) => void form.submit(event)}>
      <div>
        <p className="caption">Шаг 2 из 5</p>
        <h1>Бот, который будет передавать сообщения</h1>
        <p className="muted wizard-lead">
          У каждого проекта свой бот в Telegram. Он приносит сообщения с сайта в вашу группу и относит
          ответы обратно. Создать его можно за пару минут — бесплатно.
        </p>
      </div>
      {form.done && wizard ? <DoneNotice wizard={wizard} onChangeBot={form.edit} /> : <BotInstructions field={field} />}
      {form.checking && <CheckingNotice />}
      {form.refusal && <RefusalNotice refusal={form.refusal} />}
      <div className="notice">
        <span className="dot info" aria-hidden="true" />
        <div>
          <h3>Имя и картинку бота увидят посетители</h3>
          <p>
            Они показываются в чате на сайте. Поменять их можно позже у @BotFather: команды{' '}
            <code className="token-input">/setname</code> и <code className="token-input">/setuserpic</code>.
          </p>
        </div>
      </div>
      <WizardBotFoot projectId={wizard?.projectId} done={form.done} />
    </form>
  )
}
