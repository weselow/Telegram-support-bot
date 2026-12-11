import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Wizard } from '../../api/wizard'
import { fakeServer, meOf, ok, renderApp } from '../../test/render-app'

const PROJECT = '/api/admin/projects/7/wizard'
const wizard: Wizard = {
  projectId: 7, name: 'Мебель Дом', domains: ['mebel-dom.example'],
  steps: { site: true, bot: true, group: true, snippet: false, 'first-message': false },
  current: 'snippet', bot: { username: 'mebel_dom_support_bot', name: 'Бот' },
}

let fetchMock = fakeServer({})
const fetchCalls = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url === path).length

function serve(...answers: unknown[]) {
  fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    [`GET ${PROJECT}`]: ok(wizard),
    [`GET ${PROJECT}/first-message`]: answers.map(ok),
  })
}

describe('WizardFirstMessagePage', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('should wait for the first message', async () => {
    serve({ state: 'waiting' })
    renderApp('/projects/7/setup/first-message')
    expect(await screen.findByRole('heading', { name: 'Ждём первое сообщение' })).toBeInTheDocument()
  })

  it('should show the new state without reloading the page', async () => {
    serve({ state: 'waiting' }, { state: 'delivered' })
    renderApp('/projects/7/setup/first-message')
    await screen.findByRole('heading', { name: 'Ждём первое сообщение' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    expect(await screen.findByRole('heading', { name: 'Сообщение дошло — чат работает' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть сводку' })).toHaveAttribute('href', '/projects/7/summary')
  })

  it('should show the reason when the message did not reach the group', async () => {
    serve({ state: 'failed', error: 'no topic rights' })
    renderApp('/projects/7/setup/first-message')
    expect(await screen.findByRole('heading', { name: 'Сообщение с сайта получено, но в группу не дошло' })).toBeInTheDocument()
    expect(screen.getByText('Причина: no topic rights')).toBeInTheDocument()
  })

  it('should show the reason in words, not as a raw code', async () => {
    serve({ state: 'failed', error: 'TOPIC: no_support_desk' })
    renderApp('/projects/7/setup/first-message')
    expect(await screen.findByText('Причина: В группу: у проекта нет группы поддержки или бот не запущен')).toBeInTheDocument()
  })

  it('should stop asking once the message is delivered', async () => {
    serve({ state: 'waiting' }, { state: 'delivered' })
    renderApp('/projects/7/setup/first-message')
    await screen.findByRole('heading', { name: 'Ждём первое сообщение' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    await screen.findByRole('heading', { name: 'Сообщение дошло — чат работает' })
    const count = fetchCalls(`${PROJECT}/first-message`)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(fetchCalls(`${PROJECT}/first-message`)).toBe(count)
  })

  it('should stop asking after leaving the page', async () => {
    serve({ state: 'waiting' })
    renderApp('/projects/7/setup/first-message')
    await screen.findByRole('heading', { name: 'Ждём первое сообщение' })
    fireEvent.click(screen.getByRole('link', { name: '← Назад, к коду' }))
    const count = fetchCalls(`${PROJECT}/first-message`)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(fetchCalls(`${PROJECT}/first-message`)).toBe(count)
  })

  it('should ignore a slow answer that arrives after the delivered one', async () => {
    serve({ state: 'delivered' })
    const fast = fetchMock.getMockImplementation()
    if (!fast) throw new Error('no fetch stub')
    let late: (response: Response) => void = () => undefined
    let first = true
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== `${PROJECT}/first-message` || !first) return fast(input, init)
      first = false
      return new Promise<Response>((resolve) => { late = resolve })
    })
    renderApp('/projects/7/setup/first-message')
    await vi.waitFor(() => { expect(late).not.toBe(undefined); expect(first).toBe(false) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    await screen.findByRole('heading', { name: 'Сообщение дошло — чат работает' })
    await act(async () => {
      late(new Response(JSON.stringify({ success: true, data: { state: 'waiting' } }), { status: 200, headers: { 'content-type': 'application/json' } }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(screen.getByRole('heading', { name: 'Сообщение дошло — чат работает' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Ждём первое сообщение' })).not.toBeInTheDocument()
  })
})
