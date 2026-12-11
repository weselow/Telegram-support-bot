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
const KEY = 'pk_7f3a00000000000000000000000000aa'
const base = { publicKey: KEY, scriptUrl: 'https://chat.example/chat-widget/chat-widget.js' }
const waiting = { ...base, presence: null, hostAllowed: false, foreign: null }
const connected = { ...base, presence: { at: '2026-12-11T07:00:00Z', host: 'mebel-dom.example' }, hostAllowed: true, foreign: null }
const foreign = { ...base, presence: null, hostAllowed: false, foreign: { at: '2026-12-11T07:00:00Z', host: 'other.example' } }

let fetchMock = fakeServer({})
const fetchCalls = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url === path).length

function serve(...answers: unknown[]) {
  fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    [`GET ${PROJECT}`]: ok(wizard),
    [`GET ${PROJECT}/snippet`]: answers.map(ok),
  })
}

describe('WizardSnippetPage', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('should show the line with the project key and wait for the widget', async () => {
    serve(waiting)
    renderApp('/projects/7/setup/snippet')
    expect(await screen.findByText(`<script src="${base.scriptUrl}" data-key="${KEY}" async></script>`)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ждём, когда виджет появится на сайте' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дальше' })).toBeDisabled()
  })

  it('should show the new state without reloading the page', async () => {
    serve(waiting, connected)
    renderApp('/projects/7/setup/snippet')
    await screen.findByRole('heading', { name: 'Ждём, когда виджет появится на сайте' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    expect(await screen.findByRole('heading', { name: 'Виджет вышел на связь с mebel-dom.example' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Дальше: первое сообщение →' })).toHaveAttribute('href', '/projects/7/setup/first-message')
  })

  it('should warn about a host that is not in the list and offer to change the addresses', async () => {
    serve(foreign)
    renderApp('/projects/7/setup/snippet')
    expect(await screen.findByRole('heading', { name: 'Виджет открыли с адреса, которого нет в списке: other.example' })).toBeInTheDocument()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('other.example')
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать' }))
    expect(writeText).toHaveBeenCalledWith(`<script src="${base.scriptUrl}" data-key="${KEY}" async></script>`)
    expect(screen.getByRole('link', { name: 'Изменить адреса сайта' })).toHaveAttribute('href', '/projects/7/setup/site')
  })

  it('should not warn when the foreign host is older than the signal from the project site', async () => {
    serve({ ...connected, foreign: { at: '2026-12-11T06:00:00Z', host: 'other.example' } })
    renderApp('/projects/7/setup/snippet')
    await screen.findByRole('heading', { name: 'Виджет вышел на связь с mebel-dom.example' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('should let the owner go on when the step is already marked', async () => {
    fetchMock = fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      [`GET ${PROJECT}`]: ok({ ...wizard, steps: { ...wizard.steps, snippet: true } }),
      [`GET ${PROJECT}/snippet`]: ok(waiting),
    })
    renderApp('/projects/7/setup/snippet')
    expect(await screen.findByRole('link', { name: 'Дальше: первое сообщение →' })).toHaveAttribute('href', '/projects/7/setup/first-message')
  })

  it('should stop asking after the widget came and after leaving the page', async () => {
    serve(waiting, connected)
    const asked = () => fetchCalls(`${PROJECT}/snippet`)
    renderApp('/projects/7/setup/snippet')
    await screen.findByRole('heading', { name: 'Ждём, когда виджет появится на сайте' })
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100) })
    await screen.findByRole('heading', { name: 'Виджет вышел на связь с mebel-dom.example' })
    const count = asked()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(asked()).toBe(count)
  })

  it('should stop asking after leaving the page', async () => {
    serve(waiting)
    renderApp('/projects/7/setup/snippet')
    await screen.findByRole('heading', { name: 'Ждём, когда виджет появится на сайте' })
    fireEvent.click(screen.getByRole('link', { name: '← Назад, к группе' }))
    const count = fetchCalls(`${PROJECT}/snippet`)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(fetchCalls(`${PROJECT}/snippet`)).toBe(count)
  })
})
