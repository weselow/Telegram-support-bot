import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import type { ProjectList, ProjectSummary } from '../api/projects'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../test/render-app'
import { plural } from './ProjectsPage'

function project(overrides: Partial<ProjectSummary>): ProjectSummary {
  return {
    id: 1,
    name: 'Мебель Дом',
    domain: 'mebel-dom.example',
    connection: { status: 'ACTIVE', hasGroup: true, botUsername: 'mebel_bot' },
    openTickets: 3,
    deletable: true,
    ...overrides,
  }
}

function openProjects(list: ProjectList | ReturnType<typeof fail>[]) {
  const fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    'GET /api/admin/projects': Array.isArray(list) ? list : ok(list),
  })
  const view = renderApp('/projects')
  return { fetchMock, ...view }
}

function cardOf(name: string): HTMLElement {
  const card = screen.getByRole('link', { name }).closest('article')
  if (!card) {
    throw new Error(`No card for ${name}`)
  }
  return card
}

describe('ProjectsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should invite to add the first site when there are no projects', async () => {
    openProjects({ projects: [], limit: { used: 0, max: 5 } })

    expect(await screen.findByRole('heading', { name: 'Подключите первый сайт' })).toBeInTheDocument()
    expect(screen.getByText('Проект — это один сайт с чатом, свой бот и своя группа в Telegram.')).toBeInTheDocument()
    const add = screen.getAllByRole('link', { name: 'Добавить сайт' })
    expect(add).toHaveLength(1)
    expect(add[0]).toHaveAttribute('href', '/projects/new')
  })

  it('should list projects with their state and the place left', async () => {
    openProjects({
      projects: [
        project({}),
        project({ id: 2, name: 'Кухни', domain: null, connection: null, openTickets: 0 }),
        project({
          id: 3,
          name: 'Двери',
          connection: { status: 'ACTIVE', hasGroup: false, botUsername: 'dveri_bot' },
        }),
        project({
          id: 4,
          name: 'Матрасы',
          connection: { status: 'GROUP_LOST', hasGroup: true, botUsername: 'matrasy_bot' },
        }),
        project({
          id: 5,
          name: 'Диваны',
          connection: { status: 'TOKEN_REVOKED', hasGroup: true, botUsername: 'divany_bot' },
        }),
        project({ id: 6, name: 'Стулья', openTickets: 0 }),
        project({ id: 7, name: 'Столы', openTickets: 1 }),
      ],
      limit: { used: 7, max: 10 },
    })

    expect(await screen.findByText('7 из 10 проектов')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Добавить сайт' })).toHaveAttribute('href', '/projects/new')

    const ready = cardOf('Мебель Дом')
    expect(within(ready).getByRole('link', { name: 'Мебель Дом' })).toHaveAttribute('href', '/projects/1/summary')
    expect(within(ready).getByText('mebel-dom.example')).toBeInTheDocument()
    expect(within(ready).getByText('Всё подключено')).toBeInTheDocument()
    expect(within(ready).getByText('3 открытых обращения')).toBeInTheDocument()
    expect(within(ready).queryByRole('link', { name: 'Продолжить' })).not.toBeInTheDocument()

    const noBot = cardOf('Кухни')
    expect(within(noBot).getByText('Подключение не закончено')).toBeInTheDocument()
    expect(within(noBot).getByText('Осталось подключить бота')).toBeInTheDocument()
    expect(within(noBot).getByRole('link', { name: 'Продолжить' })).toHaveAttribute('href', '/projects/2/setup')

    const noGroup = cardOf('Двери')
    expect(within(noGroup).getByText('Подключение не закончено')).toBeInTheDocument()
    expect(within(noGroup).getByText('Осталось привязать группу в Telegram')).toBeInTheDocument()
    expect(within(noGroup).getByRole('link', { name: 'Продолжить' })).toHaveAttribute('href', '/projects/3/setup')

    const groupLost = cardOf('Матрасы')
    expect(within(groupLost).getByText('Связь сломана')).toBeInTheDocument()
    expect(within(groupLost).getByText(/потерял группу поддержки/)).toBeInTheDocument()
    expect(groupLost).toHaveClass('broken')

    expect(within(cardOf('Диваны')).getByText(/Токен бота больше не действует/)).toBeInTheDocument()
    expect(within(cardOf('Стулья')).getByText('Открытых обращений нет')).toBeInTheDocument()
    expect(within(cardOf('Столы')).getByText('1 открытое обращение')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('should open the project summary from its card', async () => {
    const { router } = openProjects({ projects: [project({ id: 8 })], limit: { used: 1, max: 5 } })

    fireEvent.click(await screen.findByRole('link', { name: 'Мебель Дом' }))

    expect(router.state.location.pathname).toBe('/projects/8/summary')
  })

  it('should hide the add button and explain the limit when it is reached', async () => {
    openProjects({
      projects: [1, 2, 3, 4, 5].map((id) => project({ id, name: `Сайт ${String(id)}` })),
      limit: { used: 5, max: 5 },
    })

    expect(await screen.findByText('5 из 5 проектов')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Добавить сайт' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Больше сайтов добавить нельзя: занято 5 мест из 5',
    )
    expect(screen.getAllByRole('article')).toHaveLength(5)
  })

  it.each([
    [1, 'занято 1 место из 1'],
    [2, 'занято 2 места из 2'],
    [5, 'занято 5 мест из 5'],
    [11, 'занято 11 мест из 11'],
    [21, 'занято 21 место из 21'],
    [22, 'занято 22 места из 22'],
  ])('should agree the word with %d places taken', async (count, text) => {
    openProjects({
      projects: Array.from({ length: count }, (_, index) => project({ id: index + 1, name: `Сайт ${String(index + 1)}` })),
      limit: { used: count, max: count },
    })

    const heading = await screen.findByRole('heading', { level: 2, name: /Больше сайтов добавить нельзя/ })
    expect(heading).toHaveTextContent(`Больше сайтов добавить нельзя: ${text}`)
  })

  it('should explain the limit instead of the invitation when no project is allowed at all', async () => {
    openProjects({ projects: [], limit: { used: 0, max: 0 } })

    expect(await screen.findByText(/Больше сайтов добавить нельзя/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Добавить сайт' })).not.toBeInTheDocument()
  })

  it('should show the error and load again on request', async () => {
    const { fetchMock } = openProjects([
      fail(503, 'SERVICE_UNAVAILABLE'),
      ok({ projects: [project({})], limit: { used: 1, max: 5 } }),
    ])

    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис временно недоступен')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('link', { name: 'Мебель Дом' })).toBeInTheDocument()
    const calls = fetchMock.mock.calls.filter(([url]) => url === '/api/admin/projects')
    expect(calls.length).toBeGreaterThanOrEqual(2)
  })

  describe('deleting a project', () => {
    const LIST = { projects: [project({ id: 8 }), project({ id: 9, name: 'Кухни' })], limit: { used: 2, max: 5 } }
    const AFTER = { projects: [project({ id: 9, name: 'Кухни' })], limit: { used: 1, max: 5 } }

    function openWithDelete(answer: FakeAnswer) {
      const fetchMock = fakeServer({
        'GET /api/admin/me': ok(meOf('owner')),
        'GET /api/admin/projects': [ok(LIST), ok(AFTER)],
        'DELETE /api/admin/projects/8': answer,
      })
      renderApp('/projects')
      return fetchMock
    }

    async function askToDelete(): Promise<HTMLElement> {
      await screen.findByRole('link', { name: 'Мебель Дом' })
      fireEvent.click(within(cardOf('Мебель Дом')).getByRole('button', { name: 'Удалить проект «Мебель Дом»' }))
      return screen.getByRole('alertdialog', { name: 'Удалить проект «Мебель Дом»?' })
    }

    it('should tell what goes and what stays and enable the button only for the exact name', async () => {
      openWithDelete(ok({ id: 8 }))

      const dialog = await askToDelete()

      expect(dialog).toHaveTextContent(/переписка с посетителями, список лидов, журнал/)
      expect(dialog).toHaveTextContent(/связка с ботом/)
      expect(dialog).toHaveTextContent(/@mebel_bot и группа в Telegram со всеми темами/)
      const input = within(dialog).getByLabelText('Название проекта — «Мебель Дом»')
      expect(input).toHaveFocus()
      const confirm = within(dialog).getByRole('button', { name: 'Удалить навсегда' })
      expect(confirm).toBeDisabled()
      fireEvent.change(input, { target: { value: 'мебель дом' } })
      expect(confirm).toBeDisabled()
      fireEvent.change(input, { target: { value: ' Мебель Дом ' } })
      expect(confirm).toBeEnabled()
    })

    it('should delete the project, say so and show the list without it', async () => {
      const fetchMock = openWithDelete(ok({ id: 8 }))
      const dialog = await askToDelete()

      fireEvent.change(within(dialog).getByLabelText(/Название проекта/), { target: { value: 'Мебель Дом' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }))

      expect(await screen.findByText('Проект «Мебель Дом» удалён.')).toBeInTheDocument()
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      await waitFor(() => {
        expect(screen.queryByRole('link', { name: 'Мебель Дом' })).not.toBeInTheDocument()
      })
      expect(screen.getByRole('link', { name: 'Кухни' })).toBeInTheDocument()
      const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/projects/8' && init?.method === 'DELETE')
      expect(call?.[1]?.body).toBe(JSON.stringify({ confirmName: 'Мебель Дом' }))
    })

    it('should close the confirmation without deleting', async () => {
      const fetchMock = openWithDelete(ok({ id: 8 }))
      const dialog = await askToDelete()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Не удалять' }))

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    })

    it('should give the focus back to the delete button when the confirmation is closed', async () => {
      openWithDelete(ok({ id: 8 }))
      const dialog = await askToDelete()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Не удалять' }))

      expect(within(cardOf('Мебель Дом')).getByRole('button', { name: 'Удалить проект «Мебель Дом»' })).toHaveFocus()
    })

    it('should close the confirmation on Escape and give the focus back to the delete button', async () => {
      openWithDelete(ok({ id: 8 }))
      const dialog = await askToDelete()

      fireEvent.keyDown(within(dialog).getByLabelText(/Название проекта/), { key: 'Escape' })

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(within(cardOf('Мебель Дом')).getByRole('button', { name: 'Удалить проект «Мебель Дом»' })).toHaveFocus()
    })

    it('should not offer to delete a project the server marks as not deletable', async () => {
      openProjects({
        projects: [project({ id: 1, name: 'Первый', deletable: false }), project({ id: 8 })],
        limit: { used: 2, max: 5 },
      })

      await screen.findByRole('link', { name: 'Первый' })

      expect(within(cardOf('Первый')).queryByRole('button', { name: /Удалить/ })).not.toBeInTheDocument()
      expect(within(cardOf('Мебель Дом')).getByRole('button', { name: 'Удалить проект «Мебель Дом»' })).toBeInTheDocument()
    })

    it('should explain that the first project cannot be deleted', async () => {
      openWithDelete(fail(409, 'PROJECT_PROTECTED'))
      const dialog = await askToDelete()

      fireEvent.change(within(dialog).getByLabelText(/Название проекта/), { target: { value: 'Мебель Дом' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }))

      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Этот проект удалить нельзя')
      expect(screen.getByRole('link', { name: 'Мебель Дом' })).toBeInTheDocument()
    })

    it('should show a server error and keep the confirmation open', async () => {
      openWithDelete(fail(500, 'INTERNAL_ERROR'))
      const dialog = await askToDelete()

      fireEvent.change(within(dialog).getByLabelText(/Название проекта/), { target: { value: 'Мебель Дом' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }))

      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Сервер ответил ошибкой (код 500)')
      expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeEnabled()
    })
  })

  describe('plural', () => {
    it.each([
      [1, 'проект'],
      [2, 'проекта'],
      [4, 'проекта'],
      [5, 'проектов'],
      [11, 'проектов'],
      [12, 'проектов'],
      [21, 'проект'],
      [22, 'проекта'],
      [111, 'проектов'],
    ])('should pick the form for %d', (count, word) => {
      expect(plural(count, 'проект', 'проекта', 'проектов')).toBe(word)
    })
  })
})
