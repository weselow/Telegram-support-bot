import { act, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getWizardFirstMessage, type Wizard, type WizardFirstMessage } from '../../api/wizard'
import { fakeServer, fail, ok, type FakeAnswer } from '../../test/render-app'
import { POLL_INTERVAL_MS, useWizardPoll } from './use-wizard-poll'

const WIZARD = '/api/admin/projects/7/wizard'
const FRESH: Wizard = {
  projectId: 7, name: 'Мебель Дом', domains: ['mebel-dom.example'],
  steps: { site: true, bot: true, group: true, snippet: true, 'first-message': true },
  current: null, bot: { username: 'mebel_dom_support_bot', name: 'Бот' },
}
const SERVER_ERROR = 'Сервер ответил ошибкой (код 500). Попробуйте ещё раз.'
const REFUSED = fail(500, 'INTERNAL_ERROR')
const isDelivered = (message: WizardFirstMessage) => message.state === 'delivered'

const onSaved = vi.fn()

/** Контекст мастера кладётся в Outlet — так его получает шаг внутри WizardLayout */
function Wrapper({ children }: PropsWithChildren) {
  return (
    <MemoryRouter initialEntries={['/poll']}>
      <Routes>
        <Route element={<Outlet context={{ wizard: { projectId: 7 }, onSaved }} />}>
          <Route path="/poll" element={children} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
}

let fetchMock = fakeServer({})
const wizardReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === WIZARD).length

/** Шаг 5 окончен сразу; wizard — что отвечает перечитывание мастера после конца */
function serve(wizard: FakeAnswer | FakeAnswer[]) {
  fetchMock = fakeServer({
    'GET /api/admin/projects/7/wizard/first-message': ok({ state: 'delivered' }),
    [`GET ${WIZARD}`]: wizard,
  })
}

/** Ответ сервера в том виде, в каком его собирает fakeServer */
const responseOf = (answer: FakeAnswer) =>
  new Response(JSON.stringify(answer.body), {
    status: answer.status,
    headers: { 'content-type': 'application/json' },
  })

/**
 * Первый запрос мастера не отвечает, пока не позовут answer; asked — запрос
 * уже пришёл. Остальные запросы идут как обычно
 */
function holdFirstWizardRead() {
  const fast = fetchMock.getMockImplementation()
  if (!fast) throw new Error('no fetch stub')
  const held = { asked: false, answer: (_response: Response): void => undefined }
  let first = true
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== WIZARD || !first) return fast(input, init)
      first = false
      held.asked = true
      return new Promise<Response>((resolve) => {
        held.answer = resolve
      })
    }),
  )
  return held
}

function renderPoll() {
  return renderHook(() => useWizardPoll(getWizardFirstMessage, isDelivered), { wrapper: Wrapper })
}

describe('use-wizard-poll', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onSaved.mockClear()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('should hand the wizard read after the end of the step to onSaved', async () => {
    serve(ok(FRESH))
    const { result } = renderPoll()

    await waitFor(() => { expect(onSaved).toHaveBeenCalledWith(FRESH) })

    expect(result.current.problem).toBeNull()
    expect(wizardReads()).toBe(1)
  })

  it('should read the wizard again until it works and clear the problem', async () => {
    serve([REFUSED, ok(FRESH)])
    const { result } = renderPoll()
    await waitFor(() => { expect(result.current.problem).toBe(SERVER_ERROR) })

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 100) })

    expect(onSaved).toHaveBeenCalledWith(FRESH)
    expect(result.current.problem).toBeNull()
    expect(wizardReads()).toBe(2)
  })

  it('should keep reading the wizard again while the page is open and stop after leaving', async () => {
    serve(REFUSED)
    const { result, unmount } = renderPoll()
    await waitFor(() => { expect(result.current.problem).toBe(SERVER_ERROR) })
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 100) })
    expect(wizardReads()).toBe(2)

    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })

    expect(wizardReads()).toBe(2)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('should start no new read when the refusal arrives after leaving the page', async () => {
    serve(REFUSED)
    const held = holdFirstWizardRead()
    const { unmount } = renderPoll()
    await waitFor(() => { expect(held.asked).toBe(true) })

    unmount()
    await act(async () => {
      held.answer(responseOf(REFUSED))
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(wizardReads()).toBe(1)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('should not hand the wizard to onSaved when it arrives after leaving the page', async () => {
    serve(ok(FRESH))
    const held = holdFirstWizardRead()
    const { unmount } = renderPoll()
    await waitFor(() => { expect(held.asked).toBe(true) })

    unmount()
    await act(async () => {
      held.answer(responseOf(ok(FRESH)))
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(onSaved).not.toHaveBeenCalled()
  })
})
