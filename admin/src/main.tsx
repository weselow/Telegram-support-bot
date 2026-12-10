import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { BASENAME, routes } from './routes'
import { SessionProvider } from './session/SessionProvider'
import './styles/tokens.css'
import './styles/base.css'
import './styles/layout.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('Element #root is missing in index.html')
}

const router = createBrowserRouter(routes, { basename: BASENAME })

createRoot(root).render(
  <StrictMode>
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>
  </StrictMode>,
)
