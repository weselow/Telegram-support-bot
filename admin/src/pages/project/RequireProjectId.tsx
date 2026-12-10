import { Outlet, useParams } from 'react-router'
import { CenteredCard } from '../../layout/CenteredCard'
import { isProjectId } from './project-id'
import { ProjectNotFoundPage } from './ProjectNotFoundPage'

interface RequireProjectIdProps {
  /** Страница вне каркаса с меню (мастер) — показать отказ в карточке по центру */
  standalone?: boolean
}

/** Ворота разделов проекта: дальше только с числовым номером проекта в адресе */
export function RequireProjectId({ standalone = false }: RequireProjectIdProps) {
  const { projectId } = useParams()
  if (isProjectId(projectId)) {
    return <Outlet />
  }
  return standalone ? (
    <CenteredCard>
      <ProjectNotFoundPage />
    </CenteredCard>
  ) : (
    <ProjectNotFoundPage />
  )
}
