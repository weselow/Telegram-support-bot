import { useState } from 'react'
import { NavLink, Outlet, useLocation, useParams } from 'react-router'
import { accountInitials, accountName } from '../session/account-label'
import { useSession } from '../session/session-context'
import { SignOutButton } from '../session/SignOutButton'
import { isProjectId } from '../pages/project/project-id'
import { Brand } from './Brand'
import { ACCOUNT_SECTIONS, PROJECT_SECTIONS, SERVICE_SECTIONS, type NavItem } from './navigation'

/**
 * Каркас кабинета (макет docs/saas-platform/mockups/dashboard.html): боковое
 * меню и содержимое раздела. На узком экране меню сворачивается под кнопку.
 */
export function AppShell() {
  const { projectId } = useParams()
  const { pathname } = useLocation()
  // Меню открыто на том адресе, где его открыли: переход по пункту закрывает его
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const menuOpen = openedAt === pathname

  return (
    <div className="app">
      <aside className="side" data-open={menuOpen}>
        <div className="side-top">
          <Brand />
          <button
            className="btn small menu-toggle"
            type="button"
            aria-expanded={menuOpen}
            aria-controls="side-menu"
            onClick={() => {
              setOpenedAt(menuOpen ? null : pathname)
            }}
          >
            {menuOpen ? 'Закрыть меню' : 'Меню'}
          </button>
        </div>
        <div className="side-menu" id="side-menu">
          {isProjectId(projectId) && <ProjectMenu projectId={projectId} />}
          <MenuGroup title="Аккаунт" items={ACCOUNT_SECTIONS} exact />
          <ServiceMenu />
          <AccountFoot />
        </div>
      </aside>
      <main className="main stack">
        <Outlet />
      </main>
    </div>
  )
}

function ProjectMenu({ projectId }: { projectId: string }) {
  const items = PROJECT_SECTIONS.map((item) => ({
    path: `/projects/${projectId}/${item.path}`,
    label: item.label,
  }))
  return (
    <>
      <div className="project-pick">
        <span>
          <strong>Проект №{projectId}</strong>
        </span>
      </div>
      <MenuGroup items={items} ariaLabel="Разделы проекта" />
    </>
  )
}

function ServiceMenu() {
  const { state } = useSession()
  if (state.status !== 'ready' || state.me.role !== 'service_owner') {
    return null
  }
  return <MenuGroup title="Сервис" items={SERVICE_SECTIONS} />
}

interface MenuGroupProps {
  items: readonly NavItem[]
  title?: string
  ariaLabel?: string
  /** Пункт отмечен только на своём адресе, а не на вложенных (/projects и /projects/5) */
  exact?: boolean
}

function MenuGroup({ items, title, ariaLabel, exact = false }: MenuGroupProps) {
  return (
    <>
      {title && <div className="nav-group">{title}</div>}
      <nav className="nav" aria-label={ariaLabel ?? title}>
        {items.map((item) => (
          <NavLink key={item.path} to={item.path} end={exact}>
            {item.label}
          </NavLink>
        ))}
      </nav>
    </>
  )
}

function AccountFoot() {
  const { state } = useSession()
  if (state.status !== 'ready') {
    return null
  }
  const username = state.me.account.tgUsername
  return (
    <div className="side-foot">
      <span className="avatar" aria-hidden="true">
        {accountInitials(state.me)}
      </span>
      <span className="side-foot-text">
        <strong className="medium">{accountName(state.me)}</strong>
        {username && <span className="caption">@{username}</span>}
        <SignOutButton className="link-button" />
      </span>
    </div>
  )
}
