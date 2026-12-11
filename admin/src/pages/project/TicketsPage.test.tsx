import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Ticket, TicketPage } from '../../api/tickets'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/tickets'

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'u-1',
    name: 'Игорь',
    phone: '+7 917 000-00-17',
    tgUserId: null,
    tgUsername: null,
    sourceUrl: 'https://mebel-dom.example/kuhni/na-zakaz',
    status: 'NEW',
    firstMessage: 'Хочу заказать кухню',
    messageCount: 2,
    delivery: 'delivered',
    createdAt: '2026-11-29T15:20:00.000Z',
    ...overrides,
  }
}

function pageOf(tickets: Ticket[], extra: Partial<TicketPage> = {}): TicketPage {
  return { tickets, total: tickets.length, page: 1, pageSize: 20, undelivered: 0, ...extra }
}

function openTickets(answers: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  const app = renderApp('/projects/5/tickets')
  return { fetchMock, ...app }
}

describe('TicketsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('should show tickets with state, delivery, source and a link to the conversation', async () => {
    openTickets({
      [`GET ${PATH}`]: ok(
        pageOf([
          ticket(),
          ticket({ id: 'u-2', name: null, phone: null, tgUserId: '9', tgUsername: 'dasha_design', sourceUrl: null, status: 'CLOSED', delivery: 'failed' }),
          ticket({ id: 'u-3', name: null, phone: null, status: 'IN_PROGRESS', delivery: 'pending' }),
        ]),
      ),
    })

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    const [first, second, third] = rows as [HTMLElement, HTMLElement, HTMLElement]
    expect(within(first).getByRole('link', { name: 'Игорь' })).toHaveAttribute('href', '/projects/5/tickets/u-1')
    expect(within(first).getByText('Новое')).toBeInTheDocument()
    expect(within(first).getByText('Доставлено')).toBeInTheDocument()
    expect(within(first).getByText('/kuhni/na-zakaz')).toBeInTheDocument()
    expect(within(second).getByRole('link', { name: '@dasha_design' })).toBeInTheDocument()
    expect(within(second).getByText('написал боту в Telegram')).toBeInTheDocument()
    expect(within(second).getByText('Не доставлено')).toBeInTheDocument()
    expect(within(third).getByRole('link', { name: 'Посетитель сайта' })).toBeInTheDocument()
    expect(within(third).getByText('Доставляется')).toBeInTheDocument()
    expect(screen.getByText('1–3 из 3')).toBeInTheDocument()
  })

  it('should show loading while the list is on its way', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
    const answerMe = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((input, init) =>
      input === PATH ? new Promise<Response>(() => undefined) : (answerMe?.(input, init) ?? Promise.reject(new Error('no fetch'))),
    )
    renderApp('/projects/5/tickets')

    expect(await screen.findByText('Загружаем обращения…')).toHaveAttribute('role', 'status')
  })

  it('should say there were no tickets yet when the project has none', async () => {
    openTickets({ [`GET ${PATH}`]: ok(pageOf([])) })

    expect(await screen.findByRole('heading', { name: 'Обращений ещё не было' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('should show an error with a retry that loads again', async () => {
    openTickets({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(pageOf([ticket()]))] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить обращения.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('table')).toBeInTheDocument()
  })

  it('should say the project is not found for a project of another account', async () => {
    openTickets({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })

    expect(await screen.findByRole('alert')).toHaveTextContent('Проект не найден')
  })

  it('should warn about undelivered messages and filter to them', async () => {
    const { fetchMock } = openTickets({
      [`GET ${PATH}`]: ok(pageOf([ticket({ delivery: 'failed' }), ticket({ id: 'u-2' })], { undelivered: 3 })),
      [`GET ${PATH}?undelivered=1`]: ok(pageOf([ticket({ delivery: 'failed' })], { undelivered: 3 })),
    })

    expect(await screen.findByText('Не дошло до группы сообщений: 3')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть журнал' })).toHaveAttribute('href', '/projects/5/logs')
    fireEvent.click(screen.getByRole('button', { name: 'Показать недоставленные' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Только недоставленные' })).toHaveAttribute('aria-pressed', 'true')
    })
    expect(await screen.findByText('1–1 из 1')).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([input]) => input)).toContain(`${PATH}?undelivered=1`)
  })

  it('should search after a pause, filter by state and offer to reset an empty result', async () => {
    openTickets({
      [`GET ${PATH}`]: ok(pageOf([ticket()])),
      [`GET ${PATH}?q=%D1%81%D1%82%D0%BE%D0%BB&status=CLOSED`]: ok(pageOf([])),
    })
    await screen.findByRole('table')

    fireEvent.click(screen.getByRole('button', { name: 'Закрытые' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по обращениям' }), { target: { value: ' стол ' } })

    expect(await screen.findByRole('heading', { name: 'По такому отбору ничего не нашлось' })).toBeInTheDocument()
    expect(screen.getByText(/Обращений со словами «стол» нет/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить отбор' }))

    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('should page forward and back', async () => {
    openTickets({
      [`GET ${PATH}`]: ok(pageOf([ticket()], { total: 25 })),
      [`GET ${PATH}?page=2`]: ok(pageOf([ticket({ id: 'u-9', name: 'Олег' })], { total: 25, page: 2 })),
    })
    await screen.findByText('1–1 из 25')
    expect(screen.getByRole('button', { name: '← Назад' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Дальше →' }))

    expect(await screen.findByRole('link', { name: 'Олег' })).toBeInTheDocument()
    expect(screen.getByText('21–21 из 25')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дальше →' })).toBeDisabled()
  })
})
