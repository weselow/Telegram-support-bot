import { act, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Wizard } from '../../api/wizard'
import { fakeServer, meOf, ok, renderApp } from '../../test/render-app'

const PROJECT = '/api/admin/projects/7/wizard'
const wizard: Wizard = {
  projectId: 7, name: 'Мебель Дом', domains: ['mebel-dom.example'],
  steps: { site: true, bot: true, group: true, snippet: false, 'first-message': false },
  current: 'snippet', bot: { username: 'mebel_dom_support_bot', name: 'Бот' },
}

function serve(...answers: unknown[]) {
  fakeServer({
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
})
