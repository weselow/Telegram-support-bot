import { useState, type SyntheticEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { ApiError, describeError } from '../../api/client'
import { createProject } from '../../api/projects'
import { saveWizardSite, type SiteForm, type Wizard } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'
import { isSiteAddress } from './site-address'
import './wizard.css'

/** Больше адресов у проекта не бывает (SITE_DOMAINS_MAX на сервере) */
const DOMAINS_MAX = 20

const BAD_ADDRESS_TEXT =
  'Это не похоже на адрес сайта. По адресу мы узнаём, что чат открыт на вашем сайте, — с неверным адресом он не заработает. Что сделать: скопируйте адрес из адресной строки браузера, например mebel-dom.example.'

const REFUSAL_TEXT: Record<string, string> = {
  PROJECT_LIMIT_REACHED:
    'Больше сайтов добавить нельзя: все места для проектов заняты. Удалите ненужный проект в списке проектов или напишите служебному боту, сколько сайтов вам нужно.',
  INVALID_NAME: 'Название — от 1 до 100 знаков, без служебных символов. Поправьте его и нажмите «Дальше» ещё раз.',
  INVALID_DOMAIN: BAD_ADDRESS_TEXT,
}

function refusalText(error: unknown): string {
  const known = error instanceof ApiError ? REFUSAL_TEXT[error.code] : undefined
  return known ?? describeError(error)
}

/** Новый проект или правка сайта у созданного; возвращает номер проекта */
async function submitSite(wizard: Wizard | null, site: SiteForm, onSaved: (wizard: Wizard) => void) {
  if (!wizard) {
    return (await createProject(site)).id
  }
  onSaved(await saveWizardSite(wizard.projectId, site))
  return wizard.projectId
}

interface DomainFieldProps {
  index: number
  value: string
  bad: boolean
  onChange: (value: string) => void
  onRemove: () => void
}

function DomainField({ index, value, bad, onChange, onRemove }: DomainFieldProps) {
  const input = (
    <input
      id={index === 0 ? 'site-address-0' : undefined}
      className={bad ? 'input bad' : 'input'}
      aria-label={index === 0 ? undefined : `Ещё один адрес сайта ${String(index)}`}
      aria-invalid={bad || undefined}
      aria-describedby={bad ? 'site-address-error' : undefined}
      placeholder={index === 0 ? 'mebel-dom.example' : 'www.mebel-dom.example'}
      autoComplete="url"
      maxLength={300}
      value={value}
      onChange={(event) => {
        onChange(event.target.value)
      }}
    />
  )
  if (index === 0) {
    return input
  }
  return (
    <div className="domain-row">
      {input}
      <button className="btn quiet small" type="button" onClick={onRemove}>
        Убрать
      </button>
    </div>
  )
}

interface SiteAddressesProps {
  domains: string[]
  bad: number[]
  onChange: (index: number, value: string) => void
  onRemove: (index: number) => void
  onAdd: () => void
}

/** Поле «Адрес сайта»: первый адрес, ещё адреса, ошибка и подсказка */
function SiteAddresses({ domains, bad, onChange, onRemove, onAdd }: SiteAddressesProps) {
  return (
    <div className="field">
      <label htmlFor="site-address-0">Адрес сайта</label>
      {domains.map((domain, index) => (
        <DomainField
          key={index}
          index={index}
          value={domain}
          bad={bad.includes(index)}
          onChange={(value) => {
            onChange(index, value)
          }}
          onRemove={() => {
            onRemove(index)
          }}
        />
      ))}
      {bad.length > 0 && (
        <span id="site-address-error" className="field-error" role="alert">
          {BAD_ADDRESS_TEXT}
        </span>
      )}
      {domains.length < DOMAINS_MAX && (
        <div>
          <button className="btn quiet small" type="button" onClick={onAdd}>
            + Добавить ещё один домен
          </button>
        </div>
      )}
      <span className="hint">
        Ещё один домен нужен, если сайт открывается по нескольким адресам: зеркала, отдельный адрес
        магазина. Поддомены (shop.mebel-dom.example) разрешаются сами — добавлять их не нужно.
        Кириллические адреса вводите как есть: мебель-дом.рф.
      </span>
    </div>
  )
}

/** Состояние формы сайта и её отправка */
function useSiteForm() {
  const { wizard, onSaved } = useWizard()
  const navigate = useNavigate()
  const [name, setName] = useState(wizard?.name ?? '')
  const [domains, setDomains] = useState<string[]>(wizard?.domains.length ? wizard.domains : [''])
  const [bad, setBad] = useState<number[]>([])
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const filled = domains.map((domain) => domain.trim()).filter((domain) => domain !== '')

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault()
    const wrong = domains.flatMap((domain, index) =>
      domain.trim() !== '' && !isSiteAddress(domain) ? [index] : [],
    )
    setBad(wrong)
    setRefusal(null)
    if (wrong.length > 0) {
      return
    }
    setBusy(true)
    try {
      const projectId = await submitSite(wizard, { name: name.trim(), domains: filled }, onSaved)
      // Новый проект: шаг 1 уходит из истории, «Назад» не создаст второй проект
      void navigate(`/projects/${String(projectId)}/setup/bot`, { replace: wizard === null })
    } catch (error) {
      setRefusal(refusalText(error))
      setBusy(false)
    }
  }

  const addresses: SiteAddressesProps = {
    domains,
    bad,
    onChange: (index, value) => {
      setDomains((list) => list.map((domain, at) => (at === index ? value : domain)))
      setBad((list) => list.filter((at) => at !== index))
    },
    onRemove: (index) => {
      setDomains((list) => list.filter((_, at) => at !== index))
      setBad([])
    },
    onAdd: () => {
      setDomains((list) => [...list, ''])
    },
  }
  const ready = name.trim() !== '' && filled.length > 0 && !busy
  return { name, setName, addresses, refusal, busy, ready, submit }
}

/** Шаг 1 мастера: название проекта и адреса сайта (макет wizard-1-site.html) */
export function WizardSitePage() {
  const { name, setName, addresses, refusal, busy, ready, submit } = useSiteForm()
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <div>
        <p className="caption">Шаг 1 из 5</p>
        <h1>Сайт, на котором появится чат</h1>
        <p className="muted wizard-lead">
          Чат заработает только на адресах, которые вы укажете здесь. Так никто не поставит ваш чат
          на чужой сайт.
        </p>
      </div>
      <section className="card">
        <div className="form">
          <div className="field">
            <label htmlFor="project-name">Название проекта</label>
            <input
              id="project-name"
              className="input"
              placeholder="Например, «Мебель Дом»"
              maxLength={100}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />
            <span className="hint">
              Видите только вы — в списке своих проектов. Посетители сайта его не увидят.
            </span>
          </div>
          <SiteAddresses {...addresses} />
        </div>
      </section>
      {refusal !== null && (
        <div className="notice bad" role="alert">
          <span className="dot bad" aria-hidden="true" />
          <p>{refusal}</p>
        </div>
      )}
      <div className="wizard-foot">
        <Link className="btn quiet" to="/projects">
          ← К списку проектов
        </Link>
        <button className={ready ? 'btn primary' : 'btn'} type="submit" disabled={!ready}>
          {busy ? 'Сохраняем…' : 'Дальше: бот →'}
        </button>
      </div>
    </form>
  )
}
