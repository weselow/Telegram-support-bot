import type { AccessAction, Application } from '../../api/invites'
import { ConfirmAction } from './ConfirmAction'
import { formatWhen, personLabel, plural } from './format'

interface ApplicationsCardProps {
  applications: Application[]
  /** @имя, чью строку подсветить; null — никакую */
  highlight: string | null
  busyId: number | null
  onDecide: (person: Application, action: AccessAction) => void
}

/** Заявки, которые ждут решения: допустить или отклонить */
export function ApplicationsCard({ applications, highlight, busyId, onDecide }: ApplicationsCardProps) {
  return (
    <section className="card" aria-labelledby="applications-heading">
      <div className="card-head">
        <h2 id="applications-heading">Заявки</h2>
        {applications.length > 0 && (
          <span className="caption">
            {plural(applications.length, ['ждёт решения', 'ждут решения', 'ждут решения'])}
          </span>
        )}
      </div>
      {applications.length === 0 ? (
        <div className="empty">
          <h3>Новых заявок нет</h3>
          <p>
            Когда кто-то войдёт без приглашения и оставит заявку, она появится здесь, а служебный
            бот пришлёт вам сообщение.
          </p>
        </div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Кто</th>
              <th>Сайт</th>
              <th className="hide-narrow">Что написал</th>
              <th className="hide-narrow">Когда</th>
              <th>
                <span className="visually-hidden">Решение</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {applications.map((application) => (
              <tr
                key={application.id}
                className={highlight !== null && application.tgUsername === highlight ? 'highlight' : undefined}
              >
                <td>{personLabel(application)}</td>
                <td className="note-cell">{application.requestSite}</td>
                <td className={application.requestNote ? 'hide-narrow note-cell' : 'hide-narrow muted'}>
                  {application.requestNote ?? 'ничего не написал'}
                </td>
                <td className="hide-narrow muted num">{formatWhen(application.createdAt)}</td>
                <td>
                  <div className="row">
                    <button
                      className="btn primary small"
                      type="button"
                      disabled={busyId === application.id}
                      onClick={() => {
                        onDecide(application, 'approve')
                      }}
                    >
                      Допустить
                    </button>
                    <ConfirmAction
                      label="Отклонить"
                      question="Отклонить заявку?"
                      confirmLabel="Да, отклонить"
                      disabled={busyId === application.id}
                      onConfirm={() => {
                        onDecide(application, 'reject')
                      }}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
