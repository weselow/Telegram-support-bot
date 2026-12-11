import { Link } from 'react-router'
import { getWizardSnippet, type WizardSnippet } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'
import { useWizardPoll } from './use-wizard-poll'
import './wizard.css'

/** Строка вставки: адрес скрипта и ключ проекта */
export function snippetLine(snippet: WizardSnippet): string {
  return `<script src="${snippet.scriptUrl}" data-key="${snippet.publicKey}" async></script>`
}

const isConnected = (snippet: WizardSnippet) => snippet.presence !== null && snippet.hostAllowed

/** Чужой адрес для предупреждения: открывали позже сигнала с адреса проекта (или сигнала нет) */
function foreignHostOf(snippet: WizardSnippet | null): string | null {
  if (!snippet) return null
  const { foreign, presence } = snippet
  if (foreign && (!presence || foreign.at > presence.at)) return foreign.host
  return presence && !snippet.hostAllowed ? presence.host : null
}

export function WizardSnippetPage() {
  const { wizard } = useWizard()
  const marked = wizard?.steps.snippet === true
  const { value: snippet, problem, projectId } = useWizardPoll(
    getWizardSnippet,
    (value) => marked || isConnected(value),
  )
  const base = `/projects/${String(projectId)}/setup`
  const line = snippet ? snippetLine(snippet) : ''
  const connected = marked || (snippet !== null && isConnected(snippet))
  const foreignHost = foreignHostOf(snippet)
  return (
    <div className="stack">
      <div><p className="caption">Шаг 4 из 5</p><h1>Одна строка кода на сайт</h1>
        <p className="muted wizard-lead">Эта строка добавляет на сайт кнопку чата — виджет. Если сайтом занимается разработчик, просто перешлите ему эту строку.</p></div>
      <section className="card">
        <ol className="todo">
          <li><p><strong>Скопируйте строку.</strong></p>
            <div className="code-line"><code>{line}</code>
              <button className="btn small" type="button" disabled={!snippet} onClick={() => void navigator.clipboard.writeText(line)}>Скопировать</button></div></li>
          <li><p><strong>Вставьте её на все страницы сайта</strong> — перед закрывающим <code>&lt;/body&gt;</code>.</p>
            <p className="muted">Обычно это общий «подвал» сайта: вставили один раз — строка появилась на всех страницах.</p></li>
          <li><p><strong>Откройте любую страницу сайта.</strong></p>
            <p className="muted">В правом нижнем углу появится кнопка чата, а мы увидим, что виджет вышел на связь.</p></li>
        </ol>
      </section>
      {snippet && !snippet.presence && !connected && <div className="notice info" role="status"><span className="pulse" /><div><h3>Ждём, когда виджет появится на сайте</h3><p>Проверяем сами: как только кто-то откроет страницу сайта со вставленной строкой, этот шаг отметится. Страницу обновлять не нужно.</p></div></div>}
      {connected && <div className="notice ok" role="status"><span className="dot ok" /><div><h3>Виджет вышел на связь{snippet?.presence && snippet.hostAllowed ? ` с ${snippet.presence.host}` : ''}</h3><p>Кнопка чата показывается на сайте. Осталось проверить, что сообщение доходит до группы.</p></div></div>}
      {foreignHost !== null && <div className="notice bad" role="alert"><span className="dot bad" /><div><h3>Виджет открыли с адреса, которого нет в списке: {foreignHost}</h3>
        <p>На таких адресах чат не показывается — так вашу строку кода не поставят на чужой сайт.</p>
        <p><strong>Что сделать:</strong> если это ваш сайт — добавьте адрес на шаге «Сайт», и чат заработает и на нём. Если адрес вам незнаком — ничего не добавляйте.</p>
        <Link className="btn primary small" to={`${base}/site`}>Изменить адреса сайта</Link></div></div>}
      <section className="card">
        <div className="card-head"><h2>Если сайт на WordPress</h2></div>
        <div className="stack">
          <p>Вставьте строку через раздел темы «Подвал» («Внешний вид» → «Настроить») или поставьте дополнение для вставки кода и добавьте строку в поле «Перед &lt;/body&gt;».</p>
          <div className="notice"><span className="dot wait" /><div><h3>Дополнения, которые склеивают скрипты в один файл, ломают виджет</h3>
            <p>После склейки виджет теряет свою строку с ключом и не запускается: кнопка чата не появится.</p>
            <p><strong>Что сделать:</strong> в настройках такого дополнения найдите список исключений и добавьте туда <code>chat-widget.js</code>.</p></div></div>
        </div>
      </section>
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      <div className="wizard-foot"><Link className="btn quiet" to={`${base}/group`}>← Назад, к группе</Link>
        {connected ? <Link className="btn primary" to={`${base}/first-message`}>Дальше: первое сообщение →</Link> : <button className="btn" type="button" disabled>Дальше</button>}</div>
    </div>
  )
}
