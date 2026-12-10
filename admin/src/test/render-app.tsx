import { render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { vi } from 'vitest'
import type { Me } from '../api/me'
import { routes } from '../routes'
import { SessionProvider } from '../session/SessionProvider'

/** Ответ сервера для подменённого fetch: код и тело */
export interface FakeAnswer {
  status: number
  body: unknown
}

export type FakeServer = Record<string, FakeAnswer | FakeAnswer[] | undefined>

export function ok(data: unknown): FakeAnswer {
  return { status: 200, body: { success: true, data } }
}

export function fail(status: number, code: string): FakeAnswer {
  return { status, body: { success: false, error: { code, message: code } } }
}

export function meOf(role: Me['role'], status: Me['account']['status'] = 'APPROVED'): Me {
  return {
    account: {
      id: 1,
      tgUserId: '111',
      tgUsername: 'viktor',
      name: 'Виктор Сергеев',
      status,
      lastLoginAt: null,
      requestSite: null,
      requestNote: null,
    },
    role,
  }
}

/**
 * Подменяет fetch: ключ — «МЕТОД адрес». Массив ответов отдаётся по очереди,
 * последний повторяется. Неизвестный адрес — 404.
 */
export function fakeServer(server: FakeServer) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const key = `${init?.method ?? 'GET'} ${url}`
    const entry = server[key]
    const answer = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    const { status, body } = answer ?? fail(404, 'NOT_FOUND')
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Кабинет целиком на адресе path (без /admin) */
export function renderApp(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const view = render(
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>,
  )
  return { router, ...view }
}
