import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/summary?period=7d'
const summary = {
  period: '7d', timezone: 'Europe/Saratov', tickets: 3, newLeads: 1, openNow: 2,
  avgFirstReplySeconds: 260, answeredBeforeReminderShare: 0.5, undelivered: 1,
  previous: { tickets: 1, newLeads: 2 }, days: [{ date: '2026-12-10', tickets: 3 }],
  connection: { status: 'ACTIVE', statusChangedAt: null }, widget: { lastSeenAt: null },
  lastEvents: [{ id: 'e-1', message: 'Изменены сроки напоминаний', severity: 'INFO', repeatCount: 2, lastOccurredAt: '2026-12-10T10:00:00Z' }],
}

function openSummary(answers: Record<string, FakeAnswer | FakeAnswer[]> = {}) {
  const fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    'GET /api/admin/projects/5': ok({ id: 5, name: 'Мебель', domain: 'example.org', connection: { status: 'ACTIVE', hasGroup: true, botUsername: 'support_bot' } }),
    'GET /api/admin/projects/5/tickets': ok({ tickets: [{ id: 'u-1', name: 'Анна', firstMessage: 'Вопрос посетителя', status: 'NEW', delivery: 'failed', createdAt: '2026-12-10T10:00:00Z', sourceUrl: null }], total: 1, page: 1, pageSize: 50, undelivered: 1 }),
    [`GET ${PATH}`]: ok(summary),
    ...answers,
  })
  renderApp('/projects/5/summary')
  return fetchMock
}

/** Сводка без обращений; связь — в состоянии connection, hasGroup — привязана ли группа проекта. */
function openEmptySummary(connection: unknown, hasGroup = true) {
  openSummary({
    [`GET ${PATH}`]: ok({ ...summary, tickets: 0, newLeads: 0, avgFirstReplySeconds: null, answeredBeforeReminderShare: null, connection }),
    'GET /api/admin/projects/5': ok({ id: 5, name: 'Мебель', domain: 'example.org', connection: { status: 'ACTIVE', hasGroup, botUsername: 'support_bot' }, openTickets: 0, deletable: true }),
    'GET /api/admin/projects/5/tickets': ok({ tickets: [], total: 0 }),
  })
}

describe('SummaryPage', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('should show six metrics, four connections, days, events and latest tickets', async () => {
    openSummary()
    const metrics = await screen.findByRole('region', { name: 'Ключевые числа' })
    expect(within(metrics).getByText('4 мин 20 с')).toBeInTheDocument()
    expect(within(metrics).getByText('50%')).toBeInTheDocument()
    expect(within(metrics).getByText('Не доставлено')).toBeInTheDocument()
    const connections = screen.getByRole('region', { name: 'Подключение' })
    for (const label of ['Сайт', 'Бот', 'Группа', 'Виджет']) expect(within(connections).getByText(label)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Обращения по дням/ })).toBeInTheDocument()
    expect(screen.getByText('Изменены сроки напоминаний')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Анна' })).toHaveAttribute('href', '/projects/5/tickets/u-1')
    expect(screen.getByText(/Старые обращения без событий/)).toBeInTheDocument()
  })

  it('should switch to 30 days', async () => {
    const fetchMock = openSummary({ 'GET /api/admin/projects/5/summary?period=30d': ok({ ...summary, period: '30d', tickets: 30 }) })
    await screen.findByText('4 мин 20 с')
    fireEvent.click(screen.getByRole('button', { name: '30 дней' }))
    expect(await screen.findByText('30', { selector: '.tile-val' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/projects/5/summary?period=30d', expect.anything())
  })

  it('should show the broken connection notice with a link to logs', async () => {
    openSummary({ [`GET ${PATH}`]: ok({ ...summary, connection: { status: 'GROUP_LOST', statusChangedAt: '2026-12-10T10:00:00Z' } }) })
    const notice = await screen.findByRole('alert')
    expect(within(notice).getByRole('link', { name: 'Открыть журнал' })).toHaveAttribute('href', '/projects/5/logs')
    expect(screen.queryByRole('button', { name: 'Проверить снова' })).not.toBeInTheDocument()
  })

  it('should show empty metrics and explain the first ticket', async () => {
    openSummary({
      [`GET ${PATH}`]: ok({ ...summary, tickets: 0, newLeads: 0, avgFirstReplySeconds: null, answeredBeforeReminderShare: null }),
      'GET /api/admin/projects/5/tickets': ok({ tickets: [], total: 0 }),
    })
    expect(await screen.findByText(/Здесь появятся числа/)).toBeInTheDocument()
    expect(screen.queryByText('null')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Ключевые числа' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Обращения по дням' })).not.toBeInTheDocument()
  })

  it('should show the heading of the empty state while the connection works and the group is bound', async () => {
    openEmptySummary(summary.connection, true)
    expect(await screen.findByRole('heading', { name: 'Всё подключено, ждём первое обращение' })).toBeInTheDocument()
    expect(screen.getByText(/Здесь появятся числа/)).toBeInTheDocument()
  })

  it('should show the empty state without the heading while the group is not bound', async () => {
    openEmptySummary(summary.connection, false)
    expect(await screen.findByText(/Здесь появятся числа/)).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Подключение' })).getByText('Не привязана')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Всё подключено, ждём первое обращение' })).not.toBeInTheDocument()
  })

  it.each([
    ['absent', null],
    ['GROUP_LOST', { status: 'GROUP_LOST', statusChangedAt: null }],
    ['TOKEN_REVOKED', { status: 'TOKEN_REVOKED', statusChangedAt: null }],
  ] as const)('should show the empty state without the heading while the connection is %s', async (_name, connection) => {
    openEmptySummary(connection)
    expect(await screen.findByText(/Здесь появятся числа/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Всё подключено, ждём первое обращение' })).not.toBeInTheDocument()
  })

  it('should show an error and reload the summary', async () => {
    openSummary({ [`GET ${PATH}`]: [fail(500, 'INTERNAL_ERROR'), ok(summary)] })
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('4 мин 20 с')).toBeInTheDocument()
  })

  it('should not show metrics for a foreign project', async () => {
    openSummary({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })
    expect(await screen.findByText(/Проект не найден: его нет/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Ключевые числа' })).not.toBeInTheDocument()
  })
})
