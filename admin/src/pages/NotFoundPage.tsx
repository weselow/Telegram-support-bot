import { Link } from 'react-router'

/** Адреса нет в кабинете или он закрыт для этого аккаунта */
export function NotFoundPage() {
  return (
    <div className="empty">
      <h1>Такой страницы нет</h1>
      <p>Возможно, ссылка устарела или раздел доступен только владельцу сервиса.</p>
      <Link className="btn primary" to="/projects">
        К проектам
      </Link>
    </div>
  )
}
