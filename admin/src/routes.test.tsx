import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp } from './test/render-app'

describe('routes', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should send a visitor without session to the sign-in screen', async () => {
    fakeServer({ 'GET /api/admin/me': fail(401, 'UNAUTHORIZED') })

    const { router } = renderApp('/projects')

    expect(await screen.findByRole('heading', { name: 'Вход в кабинет' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toBe('?next=%2Fprojects')
  })

  it('should show the pending screen to an account waiting for approval', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner', 'PENDING')) })

    renderApp('/projects')

    expect(
      await screen.findByRole('heading', { name: 'Сервис пока открыт по приглашениям' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Вы вошли как Виктор Сергеев\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeInTheDocument()
  })

  it('should let the service owner in even when the account is pending', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('service_owner', 'PENDING')) })

    renderApp('/projects')

    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
  })

  it('should open the projects list from the root address', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    const { router } = renderApp('/')

    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects')
  })

  it('should hide service owner sections from a project owner', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    renderApp('/projects')

    await screen.findByRole('heading', { name: 'Проекты' })
    expect(screen.getByRole('link', { name: 'Все проекты' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('link', { name: 'Приглашения' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Настройки сервиса' })).not.toBeInTheDocument()
  })

  it('should not open a service owner section for a project owner', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    renderApp('/invites')

    expect(await screen.findByRole('heading', { name: 'Такой страницы нет' })).toBeInTheDocument()
  })

  it.each([
    ['/invites', 'Приглашения'],
    ['/service-settings', 'Настройки сервиса'],
  ])('should open %s for the service owner', async (path, title) => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('service_owner')) })

    renderApp(path)

    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument()
    const service = screen.getByRole('navigation', { name: 'Сервис' })
    expect(within(service).getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page')
  })

  it('should open the project summary and list all project sections', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    const { router } = renderApp('/projects/5')

    expect(await screen.findByRole('heading', { name: 'Сводка' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/5/summary')
    const menu = screen.getByRole('navigation', { name: 'Разделы проекта' })
    const links = within(menu).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      'Сводка',
      'Обращения',
      'Лиды',
      'Журнал',
      'Настройки',
    ])
    expect(links[1]).toHaveAttribute('href', '/projects/5/tickets')
    expect(links[0]).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Все проекты' })).not.toHaveAttribute('aria-current')
  })

  it.each([
    ['/projects/5/tickets', 'Обращения'],
    ['/projects/5/tickets/9', 'Обращение'],
    ['/projects/5/leads', 'Лиды'],
    ['/projects/5/logs', 'Журнал'],
  ])('should open the section page %s', async (path, title) => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    renderApp(path)

    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument()
  })

  it('should open the first settings tab and switch between tabs', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/5/site': fail(503, 'UNAVAILABLE'),
      'GET /api/admin/projects/5/widget-settings': fail(503, 'UNAVAILABLE'),
      'GET /api/admin/projects/5/timing': fail(503, 'UNAVAILABLE'),
      'GET /api/admin/projects/5/texts': fail(503, 'UNAVAILABLE'),
    })

    const { router } = renderApp('/projects/5/settings')

    // Вкладка «Сайт» — настоящий экран, у него своя проверка в SiteSettingsPage.test.tsx
    expect(await screen.findByText(/Не удалось загрузить настройки сайта/)).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/5/settings/site')
    const tabs = screen.getByRole('navigation', { name: 'Разделы настроек' })
    expect(within(tabs).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Сайт',
      'Telegram',
      'Виджет',
      'Сроки',
      'Тексты',
    ])
    for (const [tab, heading] of [
      ['Telegram', 'Telegram'],
      ['Виджет', /Не удалось загрузить настройки виджета/],
      ['Сроки', /Не удалось загрузить сроки/],
      ['Тексты', /Не удалось загрузить тексты/],
    ] as const) {
      fireEvent.click(within(tabs).getByRole('link', { name: tab }))
      if (heading instanceof RegExp) {
        // Настоящие экраны — у каждого своя проверка (WidgetSettingsPage.test.tsx,
        // TimingSettingsPage.test.tsx, TextsSettingsPage.test.tsx)
        expect(await screen.findByText(heading)).toBeInTheDocument()
        continue
      }
      expect(await screen.findByRole('heading', { level: 2, name: heading })).toBeInTheDocument()
    }
  })

  it('should start the wizard on the site step for a new project', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    renderApp('/projects/new')

    expect(await screen.findByRole('heading', { name: 'Сайт, на котором появится чат' })).toBeInTheDocument()
    const steps = screen.getAllByRole('listitem')
    expect(steps).toHaveLength(5)
    expect(steps[0]).toHaveAttribute('aria-current', 'step')
  })

  it.each([
    ['bot', 'Бот, который будет передавать сообщения', 1],
    ['group', 'Группа, куда будут приходить обращения', 2],
    ['snippet', 'Одна строка кода на сайт', 3],
    ['first-message', 'Первое сообщение', 4],
  ])('should mark earlier wizard steps done on %s', async (step, title, index) => {
    const marks = { site: true, bot: index > 1, group: index > 2, snippet: index > 3, 'first-message': false }
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/5/wizard': ok({ projectId: 5, name: 'Сайт', domains: [], steps: marks, current: step }),
    })

    renderApp(`/projects/5/setup/${step}`)

    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
    const steps = screen.getAllByRole('listitem')
    expect(steps[index]).toHaveAttribute('aria-current', 'step')
    expect(steps[index - 1]).toHaveClass('done')
  })

  it('should send the setup root to the step the wizard stopped at', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/5/wizard': ok({
        projectId: 5,
        name: 'Сайт',
        domains: ['site.example'],
        steps: { site: true, bot: false, group: false, snippet: false, 'first-message': false },
        current: 'bot',
      }),
    })

    const { router } = renderApp('/projects/5/setup')

    await screen.findByRole('heading', { name: 'Бот, который будет передавать сообщения' })
    expect(router.state.location.pathname).toBe('/projects/5/setup/bot')
  })

  it.each(['/projects/abc/summary', '/projects/0/tickets', '/projects/05', '/projects/abc/setup/bot'])(
    'should show a project not found page for %s',
    async (path) => {
      fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

      renderApp(path)

      expect(await screen.findByRole('heading', { name: 'Проект не найден' })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'К списку проектов' })).toHaveAttribute('href', '/projects')
      expect(screen.queryByRole('navigation', { name: 'Разделы проекта' })).not.toBeInTheDocument()
    },
  )

  it('should show an unknown address as not found inside the cabinet', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    renderApp('/nowhere')

    expect(await screen.findByRole('heading', { name: 'Такой страницы нет' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Все проекты' })).toBeInTheDocument()
  })

  it('should explain a failed session check and retry it', async () => {
    fakeServer({
      'GET /api/admin/me': [fail(503, 'SERVICE_UNAVAILABLE'), ok(meOf('owner'))],
    })

    renderApp('/projects')

    expect(await screen.findByRole('alert')).toHaveTextContent('временно недоступен')
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }))
    expect(await screen.findByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
  })

  it('should sign out and return to the sign-in screen', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'POST /api/admin/auth/logout': ok(null),
    })

    renderApp('/projects')
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }))

    expect(await screen.findByRole('heading', { name: 'Вход в кабинет' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/auth/logout', expect.objectContaining({ method: 'POST' }))
  })

  it('should keep the cabinet open and explain when sign-out fails', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'POST /api/admin/auth/logout': fail(503, 'SERVICE_UNAVAILABLE'),
      'GET /api/admin/projects': ok({ projects: [], limit: { used: 0, max: 5 } }),
    })

    renderApp('/projects')
    fireEvent.click(await screen.findByRole('button', { name: 'Выйти' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('временно недоступен')
    expect(screen.getByRole('heading', { name: 'Проекты' })).toBeInTheDocument()
  })

  it('should toggle the menu on a narrow screen and close it on navigation', async () => {
    fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })

    const { router } = renderApp('/projects/5/summary')
    const toggle = await screen.findByRole('button', { name: 'Меню' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Закрыть меню' })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть меню' }))
    expect(screen.getByRole('button', { name: 'Меню' })).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'Меню' }))
    fireEvent.click(screen.getByRole('link', { name: 'Обращения' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Обращения' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects/5/tickets')
    expect(screen.getByRole('button', { name: 'Меню' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('should go back to sign-in when any request answers 401', async () => {
    fakeServer({ 'GET /api/admin/me': [ok(meOf('owner')), fail(401, 'UNAUTHORIZED')] })

    renderApp('/projects')
    await screen.findByRole('heading', { name: 'Проекты' })
    const { apiRequest } = await import('./api/client')
    await apiRequest('/api/admin/me').catch(() => undefined)

    expect(await screen.findByRole('heading', { name: 'Вход в кабинет' })).toBeInTheDocument()
  })
})
