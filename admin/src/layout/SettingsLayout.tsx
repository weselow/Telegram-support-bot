import { NavLink, Outlet } from 'react-router'
import { SETTINGS_TABS } from './navigation'

/** Настройки проекта: общий заголовок и вкладки, содержимое — страница вкладки */
export function SettingsLayout() {
  return (
    <>
      <div className="page-head">
        <h1>Настройки</h1>
      </div>
      <nav className="tabs" aria-label="Разделы настроек">
        {SETTINGS_TABS.map((tab) => (
          <NavLink key={tab.path} to={tab.path}>
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  )
}
