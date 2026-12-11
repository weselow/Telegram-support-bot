import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSummary } from '../../api/projects'
import type { SiteSettings } from '../../api/site-settings'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PAGE = '/projects/5/settings/site'
const PATH = '/api/admin/projects/5/site'
const ADD = 'Домены, на которых работает чат'
const LINE =
  '<script src="https://chat.example/chat-widget/chat-widget.js" data-key="pk_7f3a00000000000000000000000000aa" async></script>'
/** Сигнал виджета: две минуты назад от текущего времени */
const SEEN_MINUTES_AGO = 2
const NAME_ERROR = 'Название — от 1 до 100 знаков, без служебных символов.'

function project(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 5,
    name: 'Мебель Дом',
    domain: 'mebel-dom.example',
    connection: { status: 'ACTIVE', hasGroup: true, botUsername: 'mebel_dom_support_bot' },
    openTickets: 3,
    deletable: true,
    ...overrides,
  }
}

function view(overrides: Partial<SiteSettings> = {}): SiteSettings {
  return {
    name: 'Мебель Дом',
    domains: [
      {
        domain: 'mebel-dom.example',
        lastSeenAt: new Date(Date.now() - SEEN_MINUTES_AGO * 60_000).toISOString(),
      },
      { domain: 'www.mebel-dom.example', lastSeenAt: null },
    ],
    publicKey: 'pk_7f3a00000000000000000000000000aa',
    scriptUrl: 'https://chat.example/chat-widget/chat-widget.js',
    deletable: true,
    project: project(),
    ...overrides,
  }
}

function openSite(answers: Record<string, FakeAnswer | FakeAnswer[]>, path = PAGE) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  const { router } = renderApp(path)
  return { fetchMock, router }
}

function sent(fetchMock: ReturnType<typeof fakeServer>, method: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]): unknown => (typeof init?.body === 'string' ? JSON.parse(init.body) : undefined))
}

describe('SiteSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show the name, the domains with their signal and the snippet', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()) })

    expect(await screen.findByLabelText('Название проекта')).toHaveValue('Мебель Дом')
    const rows = within(screen.getByRole('list', { name: 'Домены проекта' })).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'mebel-dom.exampleвиджет на связи, был 2 мин назадУбрать',
      'www.mebel-dom.exampleвиджет здесь ещё не открывалиУбрать',
    ])
    expect(screen.getByText(LINE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Скопировать' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отменить' })).toBeDisabled()
  })

  it('should copy the snippet', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()) })
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    fireEvent.click(await screen.findByRole('button', { name: 'Скопировать' }))

    expect(writeText).toHaveBeenCalledWith(LINE)
  })

  it('should add a domain and show it saved', async () => {
    const added = { domain: 'shop.mebel-dom.example', lastSeenAt: null }
    const { fetchMock } = openSite({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: ok(view({ domains: [...view().domains, added] })),
    })

    fireEvent.change(await screen.findByLabelText(ADD), {
      target: { value: 'https://shop.mebel-dom.example/catalog' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить домен' }))

    expect(screen.getByText('shop.mebel-dom.example')).toBeInTheDocument()
    expect(screen.getByLabelText(ADD)).toHaveValue('')
    expect(sent(fetchMock, 'PUT')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(screen.getByText(/Домен shop\.mebel-dom\.example добавлен\./)).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([
      { name: 'Мебель Дом', domains: ['mebel-dom.example', 'www.mebel-dom.example', 'shop.mebel-dom.example'] },
    ])
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should add a domain by Enter', async () => {
    const { fetchMock } = openSite({ [`GET ${PATH}`]: ok(view()) })
    const input = await screen.findByLabelText(ADD)
    fireEvent.change(input, { target: { value: 'shop.mebel-dom.example' } })

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.getByText('shop.mebel-dom.example')).toBeInTheDocument()
    expect(input).toHaveValue('')
    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should do nothing on Enter with an empty address', async () => {
    const { fetchMock } = openSite({ [`GET ${PATH}`]: ok(view()) })
    const input = await screen.findByLabelText(ADD)

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Домены проекта' })).getAllByRole('listitem')).toHaveLength(2)
    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should not send anything when the form is submitted without changes', async () => {
    const { fetchMock } = openSite({ [`GET ${PATH}`]: ok(view()) })
    const form = (await screen.findByRole('button', { name: 'Сохранить' })).closest('form')
    if (!form) {
      throw new Error('No form')
    }

    fireEvent.submit(form)

    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should show the address error at once and not save', async () => {
    const { fetchMock } = openSite({ [`GET ${PATH}`]: ok(view()) })
    const input = await screen.findByLabelText(ADD)
    fireEvent.change(input, { target: { value: 'https://мебель дом/каталог' } })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить домен' }))

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(
      '«https://мебель дом/каталог» не похоже на адрес сайта: в нём пробел и путь к странице.',
    )
    expect(alert).toHaveTextContent('Чат открывается только на доменах из этого списка')
    expect(alert).toHaveTextContent('Что сделать: введите только домен, без «https://» и без страниц.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription(/в нём пробел и путь к странице\. Чат открывается только на доменах/)
    expect(input).toHaveAccessibleDescription(/Например: shop\.mebel-dom\.example\. Поддомены разрешаются сами/)
    expect(input).toHaveValue('https://мебель дом/каталог')
    expect(within(screen.getByRole('list', { name: 'Домены проекта' })).getAllByRole('listitem')).toHaveLength(2)

    fireEvent.change(input, { target: { value: 'shop.mebel-dom.example' } })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should not let remove the last domain', async () => {
    openSite({ [`GET ${PATH}`]: ok(view({ domains: [{ domain: 'mebel-dom.example', lastSeenAt: null }] })) })

    const remove = await screen.findByRole('button', { name: 'Убрать домен mebel-dom.example' })

    expect(remove).toBeDisabled()
    expect(remove).toHaveAccessibleDescription(
      'Последний домен убрать нельзя: чат должен открываться хотя бы на одном сайте.',
    )
  })

  it('should remove a domain and say so after saving', async () => {
    const { fetchMock } = openSite({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: ok(view({ domains: [{ domain: 'mebel-dom.example', lastSeenAt: null }] })),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Убрать домен www.mebel-dom.example' }))

    expect(screen.queryByText('www.mebel-dom.example')).not.toBeInTheDocument()
    // Остался один домен — его убрать нельзя
    expect(screen.getByRole('button', { name: 'Убрать домен mebel-dom.example' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByText(/Домен www\.mebel-dom\.example убран\./)).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([{ name: 'Мебель Дом', domains: ['mebel-dom.example'] }])
  })

  it('should stop at twenty domains', async () => {
    const domains = Array.from({ length: 20 }, (_, index) => ({
      domain: `site-${String(index)}.example`,
      lastSeenAt: null,
    }))
    openSite({ [`GET ${PATH}`]: ok(view({ domains })) })

    await screen.findByLabelText('Название проекта')

    expect(within(screen.getByRole('list', { name: 'Домены проекта' })).getAllByRole('listitem')).toHaveLength(20)
    expect(screen.queryByRole('button', { name: 'Добавить домен' })).not.toBeInTheDocument()
    expect(screen.getByText('Больше 20 доменов на одном проекте не бывает.')).toBeInTheDocument()
  })

  it('should return the saved values on cancel', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()) })
    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: 'Кухни' } })
    fireEvent.change(screen.getByLabelText(ADD), { target: { value: 'shop.mebel-dom.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить домен' }))

    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(screen.getByLabelText('Название проекта')).toHaveValue('Мебель Дом')
    expect(screen.queryByText('shop.mebel-dom.example')).not.toBeInTheDocument()
    expect(screen.getByLabelText(ADD)).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should save a new name with the spaces around it cut', async () => {
    const { fetchMock } = openSite({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: ok(view({ name: 'Кухни и диваны', project: project({ name: 'Кухни и диваны' }) })),
    })

    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: '  Кухни и диваны ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByText('Название проекта изменено: теперь «Кухни и диваны».')).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([
      { name: 'Кухни и диваны', domains: ['mebel-dom.example', 'www.mebel-dom.example'] },
    ])
    expect(screen.getByLabelText('Название проекта')).toHaveValue('Кухни и диваны')
  })

  it('should show the name error at the field and not send an empty name', async () => {
    const { fetchMock } = openSite({ [`GET ${PATH}`]: ok(view()) })
    const name = await screen.findByLabelText('Название проекта')
    fireEvent.change(name, { target: { value: '   ' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(NAME_ERROR)
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(sent(fetchMock, 'PUT')).toEqual([])

    fireEvent.change(name, { target: { value: 'Мебель Дом' } })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('should show the name error from the server at the field', async () => {
    // Независящий пробел (U+200B): клиент его не ловит, сервер название не принимает
    const { fetchMock } = openSite({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: fail(400, 'INVALID_NAME'),
    })
    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: 'Кухни\u200B' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(NAME_ERROR)
    expect(screen.getByLabelText('Название проекта')).toHaveAttribute('aria-invalid', 'true')
    expect(sent(fetchMock, 'PUT')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('should show the address message from the server', async () => {
    const { fetchMock } = openSite({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: fail(400, 'INVALID_DOMAIN'),
    })
    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: 'Кухни' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Один из адресов в списке не похож на адрес сайта.')
    expect(alert).toHaveTextContent('Чат открывается только на доменах из этого списка')
    expect(alert).toHaveTextContent('Что сделать: введите только домен, без «https://» и без страниц.')
    expect(sent(fetchMock, 'PUT')).toHaveLength(1)
  })

  it('should say so when the server fails to save', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()), [`PUT ${PATH}`]: fail(500, 'INTERNAL_ERROR') })
    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: 'Кухни' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось сохранить. Сервер ответил ошибкой (код 500). Попробуйте ещё раз.',
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('should say the project is not found when saving a project that was deleted', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()), [`PUT ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })
    fireEvent.change(await screen.findByLabelText('Название проекта'), { target: { value: 'Кухни' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проект не найден: его нет или он принадлежит другому аккаунту.',
    )
  })

  it.each([
    ['бот @mebel_dom_support_bot', project()],
    ['бот', project({ connection: null })],
  ])('should tell what goes and what stays with the project (%s stays)', async (stays, summary) => {
    openSite({ [`GET ${PATH}`]: ok(view({ project: summary })) })

    const card = (await screen.findByRole('heading', { name: 'Удалить проект' })).closest('section')
    if (!card) {
      throw new Error('No deletion card')
    }
    expect(card).toHaveTextContent(
      /Вместе с проектом удалятся: вся переписка с посетителями, список лидов, журнал и настройки на всех вкладках/,
    )
    expect(card).toHaveTextContent(
      `Останется у вас: ${stays} и группа поддержки в Telegram со всеми темами — их мы не трогаем.`,
    )
  })

  it('should delete the project after the name matches and go to the projects', async () => {
    const { fetchMock, router } = openSite({
      [`GET ${PATH}`]: ok(view()),
      'DELETE /api/admin/projects/5': ok({ id: 5 }),
      'GET /api/admin/projects': ok({ projects: [], limit: { used: 0, max: 5 } }),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Удалить проект…' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Удалить проект «Мебель Дом»?' })
    const confirm = within(dialog).getByRole('button', { name: 'Удалить навсегда' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Название проекта — «Мебель Дом»'), {
      target: { value: ' Мебель Дом ' },
    })
    fireEvent.click(confirm)

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/projects')
    })
    expect(router.state.historyAction).toBe('REPLACE')
    const call = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/admin/projects/5' && init?.method === 'DELETE',
    )
    expect(call?.[1]?.body).toBe(JSON.stringify({ confirmName: 'Мебель Дом' }))
  })

  it('should close the deletion confirmation and give the focus back', async () => {
    openSite({ [`GET ${PATH}`]: ok(view()) })
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить проект…' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Удалить проект «Мебель Дом»?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Не удалять' }))

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Удалить проект…' })).toHaveFocus()
  })

  it('should not offer deletion for the protected project', async () => {
    openSite({
      [`GET ${PATH}`]: ok(view({ deletable: false, project: project({ id: 1, deletable: false }) })),
    })

    await screen.findByLabelText('Название проекта')

    expect(screen.queryByRole('button', { name: /Удалить проект/ })).not.toBeInTheDocument()
    expect(
      screen.getByText('Этот проект удалить нельзя: через него работают сайты, подключённые до кабинета.'),
    ).toBeInTheDocument()
  })

  it('should say the project is not found for a project of another account', async () => {
    openSite({ 'GET /api/admin/projects/7/site': fail(404, 'PROJECT_NOT_FOUND') }, '/projects/7/settings/site')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проект не найден: его нет или он принадлежит другому аккаунту.',
    )
  })

  it('should offer a retry when the settings cannot be loaded', async () => {
    openSite({ [`GET ${PATH}`]: [fail(500, 'INTERNAL_ERROR'), ok(view())] })

    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))

    await waitFor(() => {
      expect(screen.getByLabelText('Название проекта')).toHaveValue('Мебель Дом')
    })
  })
})
