import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Wizard } from '../../api/wizard'
import { fail, fakeServer, meOf, ok, renderApp } from '../../test/render-app'

const NEXT = 'Дальше: бот →'

function wizardOf(overrides: Partial<Wizard> = {}): Wizard {
  return {
    projectId: 7,
    name: 'Мебель Дом',
    domains: ['mebel-dom.example', 'мебель-дом.рф'],
    steps: { site: true, bot: false, group: false, snippet: false, 'first-message': false },
    current: 'bot',
    bot: null,
    ...overrides,
  }
}

function created(id: number) {
  return {
    status: 201,
    body: {
      success: true,
      data: { id, name: 'Мебель Дом', domain: 'мебель-дом.рф', connection: null, openTickets: 0, deletable: true },
    },
  }
}

function type(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

type FetchMock = ReturnType<typeof fakeServer>

/** Запросы на адрес: «МЕТОД адрес» */
function callsTo(fetchMock: FetchMock, key: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => typeof url === 'string' && `${init?.method ?? 'GET'} ${url}` === key,
  )
}

function sentBody(fetchMock: FetchMock, key: string): unknown {
  const body = callsTo(fetchMock, key)[0]?.[1]?.body
  return typeof body === 'string' ? JSON.parse(body) : undefined
}

describe('WizardSitePage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should create a project with a cyrillic domain and go on to the bot step', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'POST /api/admin/projects': created(20),
      'GET /api/admin/projects/20/wizard': ok(wizardOf({ projectId: 20, domains: ['мебель-дом.рф'] })),
    })
    const { router } = renderApp('/projects/new')
    await screen.findByRole('heading', { name: 'Сайт, на котором появится чат' })
    expect(screen.getByRole('button', { name: NEXT })).toBeDisabled()

    type('Название проекта', ' Мебель Дом ')
    type('Адрес сайта', 'мебель-дом.рф')
    fireEvent.click(screen.getByRole('button', { name: '+ Добавить ещё один домен' }))
    type('Ещё один адрес сайта 1', 'https://www.mebel-dom.example/')
    fireEvent.click(screen.getByRole('button', { name: NEXT }))

    await screen.findByRole('heading', { name: 'Бот, который будет передавать сообщения' })
    expect(router.state.location.pathname).toBe('/projects/20/setup/bot')
    // «Назад» не возвращает на пустой шаг 1: повторная отправка создала бы второй проект
    expect(router.state.historyAction).toBe('REPLACE')
    expect(sentBody(fetchMock, 'POST /api/admin/projects')).toEqual({
      name: 'Мебель Дом',
      domains: ['мебель-дом.рф', 'https://www.mebel-dom.example/'],
    })
    const steps = screen.getAllByRole('listitem')
    expect(steps[0]).toHaveClass('done')
    expect(steps[0]).toHaveTextContent('мебель-дом.рф')
  })

  it('should point at a bad address and send nothing', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
    renderApp('/projects/new')
    await screen.findByRole('heading', { name: 'Сайт, на котором появится чат' })

    type('Название проекта', 'Мебель Дом')
    type('Адрес сайта', 'мебель дом сайт')
    fireEvent.click(screen.getByRole('button', { name: NEXT }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Это не похоже на адрес сайта')
    expect(screen.getByLabelText('Адрес сайта')).toHaveAttribute('aria-invalid', 'true')
    expect(callsTo(fetchMock, 'POST /api/admin/projects')).toHaveLength(0)

    type('Адрес сайта', 'mebel-dom.example')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('should explain the reached project limit and stay on the step', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'POST /api/admin/projects': fail(409, 'PROJECT_LIMIT_REACHED'),
    })
    const { router } = renderApp('/projects/new')
    await screen.findByRole('heading', { name: 'Сайт, на котором появится чат' })

    type('Название проекта', 'Шестой')
    type('Адрес сайта', 'sixth.example')
    fireEvent.click(screen.getByRole('button', { name: NEXT }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Больше сайтов добавить нельзя')
    expect(router.state.location.pathname).toBe('/projects/new')
    expect(screen.getByRole('button', { name: NEXT })).toBeEnabled()
  })

  it('should drop a removed extra address before sending', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'POST /api/admin/projects': created(21),
    })
    renderApp('/projects/new')
    await screen.findByRole('heading', { name: 'Сайт, на котором появится чат' })

    type('Название проекта', 'Сайт')
    type('Адрес сайта', 'site.example')
    fireEvent.click(screen.getByRole('button', { name: '+ Добавить ещё один домен' }))
    type('Ещё один адрес сайта 1', 'плохой адрес')
    fireEvent.click(screen.getByRole('button', { name: 'Убрать' }))
    fireEvent.click(screen.getByRole('button', { name: NEXT }))

    await waitFor(() => {
      expect(sentBody(fetchMock, 'POST /api/admin/projects')).toEqual({ name: 'Сайт', domains: ['site.example'] })
    })
  })

  it('should open the saved site of a created project and save changes with PUT', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/7/wizard': ok(wizardOf()),
      'PUT /api/admin/projects/7/wizard/site': ok(wizardOf({ name: 'Новое имя', domains: ['мебель-дом.рф'] })),
    })
    const { router } = renderApp('/projects/7/setup/site')

    expect(await screen.findByLabelText('Название проекта')).toHaveValue('Мебель Дом')
    expect(screen.getByLabelText('Адрес сайта')).toHaveValue('mebel-dom.example')
    expect(screen.getByLabelText('Ещё один адрес сайта 1')).toHaveValue('мебель-дом.рф')
    expect(screen.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'step')

    type('Название проекта', 'Новое имя')
    fireEvent.click(screen.getByRole('button', { name: 'Убрать' }))
    type('Адрес сайта', 'мебель-дом.рф')
    fireEvent.click(screen.getByRole('button', { name: NEXT }))

    await screen.findByRole('heading', { name: 'Бот, который будет передавать сообщения' })
    expect(router.state.location.pathname).toBe('/projects/7/setup/bot')
    expect(router.state.historyAction).toBe('PUSH')
    expect(sentBody(fetchMock, 'PUT /api/admin/projects/7/wizard/site')).toEqual({
      name: 'Новое имя',
      domains: ['мебель-дом.рф'],
    })
  })

  it('should reopen the wizard on the step it stopped at', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/7/wizard': ok(
        wizardOf({ steps: { site: true, bot: true, group: false, snippet: false, 'first-message': false }, current: 'group' }),
      ),
    })

    const { router } = renderApp('/projects/7/setup')

    await screen.findByRole('heading', { name: 'Группа, куда будут приходить обращения' })
    expect(router.state.location.pathname).toBe('/projects/7/setup/group')
    const steps = screen.getAllByRole('listitem')
    expect(steps[0]).toHaveClass('done')
    expect(steps[1]).toHaveClass('done')
  })

  it('should send a finished wizard to the project summary', async () => {
    const all = { site: true, bot: true, group: true, snippet: true, 'first-message': true }
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/7/wizard': ok(wizardOf({ steps: all, current: null })),
    })

    const { router } = renderApp('/projects/7/setup')

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects/7/summary')
    })
  })

  it.each(['/projects/99/setup', '/projects/99/setup/site', '/projects/99/setup/bot'])(
    'should show a foreign project as not found on %s',
    async (path) => {
      fakeServer({
        'GET /api/admin/me': ok(meOf('owner')),
        'GET /api/admin/projects/99/wizard': fail(404, 'PROJECT_NOT_FOUND'),
      })

      renderApp(path)

      expect(await screen.findByRole('heading', { name: 'Проект не найден' })).toBeInTheDocument()
      expect(screen.getByText('Среди ваших проектов такого нет. Возможно, его удалили.')).toBeInTheDocument()
      expect(screen.queryByLabelText('Название проекта')).not.toBeInTheDocument()
    },
  )

  it('should explain a failed load and retry it', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/7/wizard': [fail(500, 'INTERNAL_ERROR'), ok(wizardOf())],
    })
    renderApp('/projects/7/setup/site')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Не удалось открыть мастер')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByLabelText('Название проекта')).toHaveValue('Мебель Дом')
  })
})
