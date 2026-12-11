import { Link } from 'react-router'

interface ProjectNotFoundPageProps {
  /** Почему проекта нет; по умолчанию — в адресе не номер проекта */
  reason?: string
}

/** Проекта нет: в адресе не номер (/projects/abc/...) или проект не свой */
export function ProjectNotFoundPage({
  reason = 'В адресе нет номера проекта. Возможно, ссылка набрана с ошибкой.',
}: ProjectNotFoundPageProps) {
  return (
    <div className="empty">
      <h1>Проект не найден</h1>
      <p>{reason}</p>
      <Link className="btn primary" to="/projects">
        К списку проектов
      </Link>
    </div>
  )
}
