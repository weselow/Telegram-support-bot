import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { describeError } from '../../api/client'
import { checkWizardGroup, getWizard, getWizardGroup, newWizardGroupCode, type GroupError, type WizardGroup } from '../../api/wizard'
import { useWizard } from '../../layout/WizardLayout'
import './wizard.css'

const ERRORS: Record<GroupError, { title: string; why: string; action: string }> = {
  BASIC_GROUP: {
    title: 'Это обычная группа, а боту нужна группа с темами',
    why: 'В обычной группе бот не сможет завести отдельную тему для каждого посетителя.',
    action: 'Откройте настройки группы → «Темы» → включите. Telegram сам превратит группу в супергруппу. Потом отправьте код ещё раз.',
  },
  TOPICS_DISABLED: {
    title: 'В группе выключены темы',
    why: 'Бот заводит отдельную тему на каждого посетителя — без тем все разговоры смешаются в одну ленту.',
    action: 'Откройте настройки группы → «Темы» → включите. Код отправлять заново не нужно — нажмите «Проверить снова».',
  },
  BOT_NOT_ADMIN: {
    title: 'Бот в группе, но он не администратор',
    why: 'Обычный участник не может создавать темы и видеть ответы сотрудников.',
    action: 'Добавьте бота в администраторы группы. Потом нажмите «Проверить снова».',
  },
  TOPICS_RIGHT_MISSING: {
    title: 'Боту не дали право «Управление темами»',
    why: 'Без этого права бот не сможет завести тему для нового посетителя.',
    action: 'В правах администратора бота включите «Управление темами». Потом нажмите «Проверить снова».',
  },
  OTHER_PERSON: {
    title: 'Код отправил другой человек',
    why: 'Привязать группу может только владелец аккаунта.',
    action: 'Отправьте команду с кодом в группу сами, со своего аккаунта Telegram.',
  },
  GROUP_MIGRATED: {
    title: 'Группа стала супергруппой — отправьте команду с кодом ещё раз',
    why: 'Когда в группе включают темы, Telegram меняет её номер, и прежняя проверка уже не находит группу.',
    action: 'Отправьте команду с кодом в группу ещё раз. Если код устарел, получите новый.',
  },
  GROUP_TAKEN: {
    title: 'Эта группа уже привязана к другому проекту',
    why: 'Одна группа принимает обращения только с одного проекта, иначе разговоры с разных сайтов перемешаются.',
    action: 'Создайте для этого сайта новую группу или отвяжите эту в настройках того проекта.',
  },
}

function GroupInstructions({ group, botName, newCode, expired }: { group: WizardGroup; botName: string; newCode: () => void; expired: boolean }) {
  return (
    <section className="card">
      <ol className="todo">
        <li><p><strong>Создайте группу в Telegram</strong> или возьмите готовую.</p></li>
        <li><p><strong>Включите в группе темы.</strong> Настройки группы → «Темы» → включить.</p></li>
        <li><p><strong>Добавьте бота администратором.</strong> Выберите @{botName} и оставьте включённым право «Управление темами».</p></li>
        <li>
          <p><strong>Отправьте в группу эту команду</strong> — сами, со своего аккаунта:</p>
          {expired ? (
            <><p>Код действовал 15 минут и устарел. Получите новый и отправьте его в группу.</p>
              <button className="btn primary small" type="button" onClick={newCode}>Получить новый код</button></>
          ) : (
            <><div className="code-line"><code>{`/connect ${group.code ?? ''}`}</code>
              <button className="btn small" type="button" onClick={() => void navigator.clipboard.writeText(`/connect ${group.code ?? ''}`)}>Скопировать</button>
            </div><p className="caption">Код действует 15 минут. Номер группы искать не нужно — мы узнаем его сами.</p></>
          )}
        </li>
      </ol>
    </section>
  )
}

export function WizardGroupPage() {
  const { wizard, onSaved } = useWizard()
  const projectId = wizard?.projectId
  const onSavedRef = useRef(onSaved)
  const [group, setGroup] = useState<WizardGroup | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [now, setNow] = useState(0)

  useEffect(() => { onSavedRef.current = onSaved }, [onSaved])

  useEffect(() => {
    if (projectId === undefined) return undefined
    const lifecycle = { active: true }
    let reported = false
    const refresh = async () => {
      try {
        const state = await getWizardGroup(projectId)
        if (lifecycle.active) {
          const next = state.code === null && state.status === 'waiting' ? await newWizardGroupCode(projectId) : state
          setNow(Date.now())
          setGroup(next)
          if (next.status === 'connected' && !reported) {
            reported = true
            void getWizard(projectId).then(
              (latest) => { if (lifecycle.active) onSavedRef.current(latest) },
              (error: unknown) => { if (lifecycle.active) setProblem(describeError(error)) },
            )
          }
        }
      } catch (error) {
        if (lifecycle.active) setProblem(describeError(error))
      }
    }
    void refresh()
    const timer = window.setInterval(() => { setNow(Date.now()); void refresh() }, 3_000)
    return () => { lifecycle.active = false; window.clearInterval(timer) }
  }, [projectId])

  const change = async (action: () => Promise<WizardGroup>) => {
    setBusy(true)
    setProblem(null)
    try {
      const next = await action()
      setGroup(next)
      if (next.status === 'connected' && projectId !== undefined) onSaved(await getWizard(projectId))
    } catch (error) { setProblem(describeError(error)) }
    finally { setBusy(false) }
  }
  const base = `/projects/${String(projectId)}/setup`
  const refusal = group?.error ? ERRORS[group.error] : null
  const expired = group?.expiresAt === null || (group?.expiresAt !== undefined && new Date(group.expiresAt).getTime() <= now)
  return (
    <div className="stack">
      <div><p className="caption">Шаг 3 из 5</p><h1>Группа, куда будут приходить обращения</h1>
        <p className="muted wizard-lead">Каждый посетитель сайта получит в этой группе свою тему. Сотрудники отвечают прямо в теме — ответ уходит посетителю в чат.</p></div>
      {group?.status !== 'connected' && group && <GroupInstructions group={group} botName={wizard?.bot?.username ?? 'бот'} expired={expired} newCode={() => { if (projectId !== undefined) void change(() => newWizardGroupCode(projectId)) }} />}
      {group?.status === 'waiting' && <div className="notice info" role="status"><span className="pulse" /><div><h3>Ждём команду с кодом</h3><p>Как только она появится в группе, мы проверим группу и права бота. Страницу обновлять не нужно.</p></div></div>}
      {refusal && <div className="notice bad" role="alert"><span className="dot bad" /><div><h3>{refusal.title}</h3><p>{refusal.why}</p><p><strong>Что сделать:</strong> {refusal.action}</p>
        <button className="btn primary small" type="button" disabled={busy} onClick={() => { if (projectId !== undefined) void change(() => checkWizardGroup(projectId)) }}>Проверить снова</button></div></div>}
      {group?.status === 'connected' && <div className="notice ok" role="status"><span className="dot ok" /><div><h3>Группа «{group.groupTitle ?? 'поддержки'}» привязана</h3><p>Бот может создавать темы и получать ответы сотрудников.</p></div></div>}
      {problem && <div className="notice bad" role="alert">{problem}</div>}
      <div className="wizard-foot"><Link className="btn quiet" to={`${base}/bot`}>← Назад, к боту</Link>
        {group?.status === 'connected' ? <Link className="btn primary" to={`${base}/snippet`}>Дальше: код на сайт →</Link> : <button className="btn" type="button" disabled>Дальше</button>}</div>
    </div>
  )
}
