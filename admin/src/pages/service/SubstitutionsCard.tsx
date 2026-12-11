import { SUBSTITUTION_MAX_LENGTH, type ServiceSubstitutions } from '../../api/service-settings'
import { AUTO_PLACEHOLDERS } from './service-texts'

interface Props {
  values: ServiceSubstitutions
  onChange: (patch: Partial<ServiceSubstitutions>) => void
}

const OWN: { name: keyof ServiceSubstitutions; what: string }[] = [
  { name: 'service', what: 'Название сервиса' },
  { name: 'help', what: 'Куда писать о неполадках сервиса' },
]

/** Список подстановок: четыре бот заполняет сам, значения двух задаёт владелец сервиса */
export function SubstitutionsCard({ values, onChange }: Props) {
  return (
    <section className="card" aria-labelledby="vars-h">
      <div className="card-head">
        <h2 id="vars-h">Подстановки</h2>
      </div>
      <p className="muted vars-about">
        Слова в фигурных скобках бот заменяет сам. Список один на весь сервис: владельцы проектов видят его на
        вкладке «Тексты» и пользуются им, но менять не могут.
      </p>
      <table className="table">
        <thead>
          <tr>
            <th>Подстановка</th>
            <th>Что подставится</th>
            <th>Откуда берётся</th>
            <th className="hide-narrow">Пример</th>
          </tr>
        </thead>
        <tbody>
          {AUTO_PLACEHOLDERS.map((item) => (
            <tr key={item.name}>
              <td className="mono">{`{${item.name}}`}</td>
              <td>{item.what}</td>
              <td className="muted">{item.source}</td>
              <td className="hide-narrow muted">{item.example}</td>
            </tr>
          ))}
          {OWN.map((item) => (
            <tr key={item.name}>
              <td className="mono">{`{${item.name}}`}</td>
              <td>
                <label htmlFor={`v-${item.name}`}>{item.what}</label>
              </td>
              <td>
                <input
                  className="input"
                  id={`v-${item.name}`}
                  value={values[item.name]}
                  maxLength={SUBSTITUTION_MAX_LENGTH}
                  onChange={(event) => {
                    onChange({ [item.name]: event.target.value })
                  }}
                />
              </td>
              <td className="hide-narrow muted">задаёте вы</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
