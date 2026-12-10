import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp } from '../../test/render-app'
import { LOGIN_POLL_INTERVAL_MS } from './use-login-flow'

const LINK = { link: 'https://t.me/test_service_bot?start=abc', expiresInSeconds: 300 }

function status(value: string) {
  return ok({ status: value })
}

function pollsOf(fetchMock: ReturnType<typeof fakeServer>) {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/admin/auth/login/status')
}

async function nextPoll() {
  await act(() => vi.advanceTimersByTimeAsync(LOGIN_POLL_INTERVAL_MS))
}

async function openLogin() {
  renderApp('/login')
  fireEvent.click(await screen.findByRole('button', { name: 'Войти через Telegram' }))
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('should give the bot link and open the cabinet once the sign-in is confirmed', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': [fail(401, 'UNAUTHORIZED'), ok(meOf('owner'))],
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': [status('waiting'), status('opened'), status('confirmed')],
    })

    await openLogin()

    const link = await screen.findByRole('link', { name: 'Открыть Telegram' })
    expect(link).toHaveAttribute('href', LINK.link)
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText('Ссылка для входа действует 5 мин.')).toBeInTheDocument()
    await nextPoll()
    expect(screen.getByRole('heading', { name: 'Ждём подтверждения' })).toBeInTheDocument()
    await nextPoll()
    expect(await screen.findByRole('heading', { name: 'Бот открыт' })).toBeInTheDocument()
    await nextPoll()
    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
    await nextPoll()
    await nextPoll()
    expect(pollsOf(fetchMock)).toHaveLength(3)
  })

  it.each([
    [fail(401, 'UNAUTHORIZED'), 'браузер не сохранил'],
    [fail(503, 'SERVICE_UNAVAILABLE'), 'временно недоступен'],
  ])(
    'should explain when the cabinet does not open after confirmation (%o)',
    async (answer, text) => {
      const fetchMock = fakeServer({
        'GET /api/admin/me': [fail(401, 'UNAUTHORIZED'), answer, ok(meOf('owner'))],
        'POST /api/admin/auth/login': ok(LINK),
        'GET /api/admin/auth/login/status': status('confirmed'),
      })

      await openLogin()
      await screen.findByRole('link', { name: 'Открыть Telegram' })
      await nextPoll()

      expect(await screen.findByRole('heading', { name: 'Кабинет не открылся' })).toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(text)
      expect(screen.getByRole('button', { name: 'Новая ссылка' })).toBeInTheDocument()
      await nextPoll()
      await nextPoll()
      expect(pollsOf(fetchMock)).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }))
      expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
    },
  )

  it('should ask for a new link when the cabinet does not open after confirmation', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': [status('confirmed'), status('waiting')],
    })

    await openLogin()
    await screen.findByRole('link', { name: 'Открыть Telegram' })
    await nextPoll()
    fireEvent.click(await screen.findByRole('button', { name: 'Новая ссылка' }))

    expect(await screen.findByRole('link', { name: 'Открыть Telegram' })).toBeInTheDocument()
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(posts).toHaveLength(2)
  })

  it.each([
    [429, 'RATE_LIMITED', 'Подождите минуту'],
    [503, 'SERVICE_BOT_UNAVAILABLE', 'временно недоступен'],
  ])('should explain answer %i when asking for a link', async (code, errorCode, text) => {
    fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': fail(code, errorCode),
    })

    await openLogin()

    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Войти через Telegram' })).toBeEnabled()
  })

  it.each([
    ['rejected', 'Вход отклонён'],
    ['expired', 'Ссылка для входа устарела'],
    ['failed', 'Войти не получилось'],
  ])('should offer a new link when the sign-in ends as %s', async (outcome, title) => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': status(outcome),
    })

    await openLogin()
    await screen.findByRole('link', { name: 'Открыть Telegram' })
    await nextPoll()

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
    await nextPoll()
    await nextPoll()
    expect(pollsOf(fetchMock)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Новая ссылка' }))
    expect(await screen.findByRole('link', { name: 'Открыть Telegram' })).toBeInTheDocument()
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
    expect(posts).toHaveLength(2)
  })

  it('should not offer a new link to a blocked account', async () => {
    fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': status('blocked'),
    })

    await openLogin()
    await screen.findByRole('link', { name: 'Открыть Telegram' })
    await nextPoll()

    expect(await screen.findByRole('heading', { name: 'Доступ закрыт' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Новая ссылка' })).not.toBeInTheDocument()
  })

  it('should keep polling after a lost connection', async () => {
    fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': [fail(503, 'SERVICE_UNAVAILABLE'), status('opened')],
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await openLogin()
    await screen.findByRole('link', { name: 'Открыть Telegram' })
    await nextPoll()

    expect(await screen.findByText(/Связь с сервером прервалась/)).toBeInTheDocument()
    await nextPoll()
    expect(await screen.findByRole('heading', { name: 'Бот открыт' })).toBeInTheDocument()
    expect(screen.queryByText(/Связь с сервером прервалась/)).not.toBeInTheDocument()
  })

  it('should stop polling when the page is closed', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': fail(401, 'UNAUTHORIZED'),
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': status('waiting'),
    })
    const { unmount } = renderApp('/login')
    fireEvent.click(await screen.findByRole('button', { name: 'Войти через Telegram' }))
    await screen.findByRole('link', { name: 'Открыть Telegram' })

    unmount()
    await nextPoll()
    await nextPoll()

    expect(pollsOf(fetchMock)).toHaveLength(0)
  })

  it('should send a signed-in owner from the sign-in screen to the cabinet', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    const { router } = renderApp('/login')

    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects')
  })

  it('should return to the address the visitor came from after sign-in', async () => {
    fakeServer({
      'GET /api/admin/me': [fail(401, 'UNAUTHORIZED'), ok(meOf('owner'))],
      'POST /api/admin/auth/login': ok(LINK),
      'GET /api/admin/auth/login/status': status('confirmed'),
    })

    const { router } = renderApp('/projects/5/tickets/9')
    fireEvent.click(await screen.findByRole('button', { name: 'Войти через Telegram' }))
    await screen.findByRole('link', { name: 'Открыть Telegram' })
    await nextPoll()

    expect(await screen.findByRole('heading', { level: 1, name: 'Обращение' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/5/tickets/9')
  })

  it.each([
    '//evil.example',
    'https://evil.example/projects',
    '/\\evil.example',
  ])('should not leave the cabinet for the return address %s', async (next) => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    const { router } = renderApp(`/login?next=${encodeURIComponent(next)}`)

    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects')
  })
})
