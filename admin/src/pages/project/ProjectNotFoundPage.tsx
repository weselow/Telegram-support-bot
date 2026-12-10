import { Link } from 'react-router'

/** В адресе не номер проекта: /projects/abc/... */
export function ProjectNotFoundPage() {
  return (
    <div className="empty">
      <h1>Проект не найден</h1>
      <p>В адресе нет номера проекта. Возможно, ссылка набрана с ошибкой.</p>
      <Link className="btn primary" to="/projects">
        К списку проектов
      </Link>
    </div>
  )
}
