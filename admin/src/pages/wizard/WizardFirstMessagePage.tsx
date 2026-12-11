import { Link } from 'react-router'
import { getWizardFirstMessage, type WizardFirstMessage } from '../../api/wizard'
import { describeReason } from '../project/ticket-format'
import { useWizardPoll } from './use-wizard-poll'
import './wizard.css'

const isDelivered = (message: WizardFirstMessage) => message.state === 'delivered'

export function WizardFirstMessagePage() {
  const { value: message, problem, projectId } = useWizardPoll(getWizardFirstMessage, isDelivered)
  const base = `/projects/${String(projectId)}/setup`
  return (
    <div className="stack">
      <div><p className="caption">Шаг 5 из 5</p><h1>Первое сообщение</h1>
        <p className="muted wizard-lead">Проверим весь путь: сообщение с сайта должно дойти до группы.</p></div>
      <section className="card">
        <ol className="todo">
          <li><p><strong>Откройте сайт</strong> и нажмите кнопку чата.</p></li>
          <li><p><strong>Напишите что-нибудь</strong> — например, «Проверка».</p><p className="muted">Сообщение должно прийти в группу за пару секунд.</p></li>
        </ol>
      </section>
      {message?.state === 'waiting' && <div className="notice info" role="status"><span className="pulse" /><div><h3>Ждём первое сообщение</h3><p>Как только оно придёт с сайта и дойдёт до группы, подключение закончится. Страницу обновлять не нужно.</p></div></div>}
      {message?.state === 'failed' && <div className="notice bad" role="alert"><span className="dot bad" /><div><h3>Сообщение с сайта получено, но в группу не дошло</h3>
        {message.error && <p>Причина: {describeReason(message.error)}</p>}
        <p>Ваше сообщение сохранено. Проверьте, что бот остался администратором группы и у него есть право «Управление темами».</p>
        <Link className="btn quiet small" to={`${base}/group`}>Вернуться к шагу 3</Link></div></div>}
      {message?.state === 'delivered' && <section className="card"><div className="empty">
        <p className="caption">Шаг 5 из 5 · подключение закончено</p><h2>Сообщение дошло — чат работает</h2>
        <p>В группе появилась тема с вашим сообщением. Ответьте в ней — и ответ уйдёт в чат на сайте.</p>
        <Link className="btn primary large" to={`/projects/${String(projectId)}/summary`}>Открыть сводку</Link></div></section>}
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      <div className="wizard-foot"><Link className="btn quiet" to={`${base}/snippet`}>← Назад, к коду</Link></div>
    </div>
  )
}
