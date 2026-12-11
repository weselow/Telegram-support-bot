import { Navigate, type RouteObject } from 'react-router'
import { AppShell } from './layout/AppShell'
import { SettingsLayout } from './layout/SettingsLayout'
import { WizardLayout } from './layout/WizardLayout'
import { LoginPage } from './pages/login/LoginPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { LeadsPage } from './pages/project/LeadsPage'
import { LogsPage } from './pages/project/LogsPage'
import { RequireProjectId } from './pages/project/RequireProjectId'
import { SummaryPage } from './pages/project/SummaryPage'
import { TicketPage } from './pages/project/TicketPage'
import { TicketsPage } from './pages/project/TicketsPage'
import { InvitesPage } from './pages/service/InvitesPage'
import { ServiceSettingsPage } from './pages/service/ServiceSettingsPage'
import { SiteSettingsPage } from './pages/settings/SiteSettingsPage'
import { TelegramSettingsPage } from './pages/settings/TelegramSettingsPage'
import { TextsSettingsPage } from './pages/settings/TextsSettingsPage'
import { TimingSettingsPage } from './pages/settings/TimingSettingsPage'
import { WidgetSettingsPage } from './pages/settings/WidgetSettingsPage'
import { WizardBotPage } from './pages/wizard/WizardBotPage'
import { WizardFirstMessagePage } from './pages/wizard/WizardFirstMessagePage'
import { WizardGroupPage } from './pages/wizard/WizardGroupPage'
import { WizardResume } from './pages/wizard/WizardResume'
import { WizardSitePage } from './pages/wizard/WizardSitePage'
import { WizardSnippetPage } from './pages/wizard/WizardSnippetPage'
import { RequireServiceOwner } from './session/RequireServiceOwner'
import { RequireSession } from './session/RequireSession'

/** Адрес, с которого кабинет раздаётся сервером (как base в vite.config.ts) */
export const BASENAME = '/admin'

/**
 * Все адреса кабинета. Каждый раздел — своя страница в src/pages; новая
 * задача экрана правит свою страницу, а не этот список.
 */
export const routes: RouteObject[] = [
  { path: 'login', element: <LoginPage /> },
  {
    element: <RequireSession />,
    children: [
      { index: true, element: <Navigate to="/projects" replace /> },
      {
        path: 'projects/new',
        element: <WizardLayout />,
        children: [{ index: true, element: <WizardSitePage /> }],
      },
      {
        path: 'projects/:projectId/setup',
        element: <RequireProjectId standalone />,
        children: [
          {
            element: <WizardLayout />,
            children: [
              { index: true, element: <WizardResume /> },
              { path: 'site', element: <WizardSitePage /> },
              { path: 'bot', element: <WizardBotPage /> },
              { path: 'group', element: <WizardGroupPage /> },
              { path: 'snippet', element: <WizardSnippetPage /> },
              { path: 'first-message', element: <WizardFirstMessagePage /> },
            ],
          },
        ],
      },
      {
        element: <AppShell />,
        children: [
          { path: 'projects', element: <ProjectsPage /> },
          {
            path: 'projects/:projectId',
            element: <RequireProjectId />,
            children: [
              { index: true, element: <Navigate to="summary" replace /> },
              { path: 'summary', element: <SummaryPage /> },
              { path: 'tickets', element: <TicketsPage /> },
              { path: 'tickets/:ticketId', element: <TicketPage /> },
              { path: 'leads', element: <LeadsPage /> },
              { path: 'logs', element: <LogsPage /> },
              {
                path: 'settings',
                element: <SettingsLayout />,
                children: [
                  { index: true, element: <Navigate to="site" replace /> },
                  { path: 'site', element: <SiteSettingsPage /> },
                  { path: 'telegram', element: <TelegramSettingsPage /> },
                  { path: 'widget', element: <WidgetSettingsPage /> },
                  { path: 'timing', element: <TimingSettingsPage /> },
                  { path: 'texts', element: <TextsSettingsPage /> },
                ],
              },
            ],
          },
          {
            element: <RequireServiceOwner />,
            children: [
              { path: 'invites', element: <InvitesPage /> },
              { path: 'service-settings', element: <ServiceSettingsPage /> },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]
