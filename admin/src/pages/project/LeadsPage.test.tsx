import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Lead, LeadPage } from '../../api/leads'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/leads'

function lead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'u-1',
    name: 'Игорь',
    phone: '+7 917 000-00-17',
    tgUserId: null,
    tgUsername: null,
    sourceUrl: 'https://mebel-dom.example/kuhni/na-zakaz',
    firstMessage: 'Хочу заказать кухню',
    contactReceivedAt: '2026-11-29T15:22:00.000Z',
    handledAt: null,
    createdAt: '2026-11-29T15:20:00.000Z',
    ...overrides,
  }
}

function pageOf(leads: Lead[], extra: Partial<LeadPage> = {}): LeadPage {
  return { leads, total: leads.length, page: 1, pageSize: 50, ...extra }
}

function openLeads(answers: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  const app = renderApp('/projects/5/leads')
  return { fetchMock, ...app }
}

function requested(fetchMock: ReturnType<typeof fakeServer>): string[] {
  return fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${typeof input === 'string' ? input : ''}`)
}

describe('LeadsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('should show the leads of the project with contacts, source and a link to the conversation', async () => {
    openLeads({
      [`GET ${PATH}`]: ok(
        pageOf([
          lead(),
          lead({
            id: 'u-2',
            name: 'Даша',
            phone: null,
            tgUserId: '9001',
            tgUsername: 'dasha_design',
            sourceUrl: null,
            handledAt: '2026-11-30T10:00:00.000Z',
          }),
          lead({ id: 'u-3', name: null, tgUserId: '9002', sourceUrl: null, firstMessage: null }),
        ]),
      ),
    })

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3)
    const [first, second, third] = rows as [HTMLElement, HTMLElement, HTMLElement]
    expect(within(first).getByText('новый')).toBeInTheDocument()
    expect(within(first).getByRole('link', { name: '+7 917 000-00-17' })).toHaveAttribute('href', 'tel:+79170000017')
    expect(within(first).getByText('/kuhni/na-zakaz')).toBeInTheDocument()
    expect(within(first).getByRole('link', { name: 'Переписка' })).toHaveAttribute('href', '/projects/5/tickets/u-1')
    expect(within(first).getByRole('checkbox', { name: 'Обработан: Игорь' })).not.toBeChecked()
    expect(within(second).getByRole('link', { name: '@dasha_design' })).toHaveAttribute('href', 'https://t.me/dasha_design')
    expect(within(second).getByText('из Telegram')).toBeInTheDocument()
    expect(within(second).getByRole('checkbox', { name: 'Обработан: Даша' })).toBeChecked()
    expect(within(third).getByRole('checkbox', { name: 'Обработан: Без имени' })).toBeInTheDocument()
    expect(screen.getByText('1–3 из 3')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Выгрузить в CSV' })).toHaveAttribute('href', `${PATH}.csv`)
  })

  it('should show loading while the list is on its way', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
    const answerMe = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((input, init) =>
      input === PATH ? new Promise<Response>(() => undefined) : (answerMe?.(input, init) ?? Promise.reject(new Error('no fetch'))),
    )
    renderApp('/projects/5/leads')

    expect(await screen.findByText('Загружаем лиды…')).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('should explain where leads come from when the project has none', async () => {
    openLeads({ [`GET ${PATH}`]: ok(pageOf([])) })

    expect(await screen.findByRole('heading', { name: 'Лидов пока нет' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Посмотреть, как бот просит телефон' })).toHaveAttribute(
      'href',
      '/projects/5/settings/texts',
    )
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('should show an error with a retry that loads again', async () => {
    openLeads({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(pageOf([lead()]))] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить лиды.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByRole('table')).toBeInTheDocument()
  })

  it('should say the project is not found for a project of another account', async () => {
    openLeads({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })

    expect(await screen.findByRole('alert')).toHaveTextContent('Проект не найден')
    expect(screen.queryByRole('link', { name: 'Выгрузить в CSV' })).not.toBeInTheDocument()
  })

  it('should search after a pause and offer to reset an empty result', async () => {
    const { fetchMock } = openLeads({
      [`GET ${PATH}`]: ok(pageOf([lead()])),
      [`GET ${PATH}?q=%D0%9D%D0%B8%D0%BA%D0%BE%D0%BB%D0%B0%D0%B9&state=new`]: ok(pageOf([])),
    })
    await screen.findByRole('table')

    fireEvent.click(screen.getByRole('button', { name: 'Новые' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск по лидам' }), { target: { value: ' Николай ' } })

    expect(await screen.findByRole('heading', { name: 'По такому отбору ничего не нашлось' })).toBeInTheDocument()
    expect(screen.getByText(/Лидов по запросу «Николай» нет/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Выгрузить в CSV' })).toHaveAttribute(
      'href',
      `${PATH}.csv?q=%D0%9D%D0%B8%D0%BA%D0%BE%D0%BB%D0%B0%D0%B9&state=new`,
    )
    expect(screen.getByRole('button', { name: 'Новые' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить отбор' }))

    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
    expect(requested(fetchMock).filter((call) => call.startsWith(`GET ${PATH}`))).toContain(`GET ${PATH}?state=new`)
  })

  it('should page through many leads', async () => {
    const two = [lead(), lead({ id: 'u-2' })]
    openLeads({
      [`GET ${PATH}`]: ok(pageOf(two, { total: 5, pageSize: 2 })),
      [`GET ${PATH}?page=2`]: ok(pageOf(two, { total: 5, pageSize: 2, page: 2 })),
      [`GET ${PATH}?page=3`]: ok(pageOf([lead()], { total: 5, pageSize: 2, page: 3 })),
    })

    expect(await screen.findByText('1–2 из 5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '← Назад' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Дальше →' }))
    expect(await screen.findByText('3–4 из 5')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Дальше →' }))
    expect(await screen.findByText('5–5 из 5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дальше →' })).toBeDisabled()
  })

  it('should mark a lead handled and take the mark off', async () => {
    const { fetchMock } = openLeads({
      [`GET ${PATH}`]: ok(pageOf([lead()])),
      [`PUT ${PATH}/u-1/handled`]: [
        ok({ id: 'u-1', handledAt: '2026-12-11T10:00:00.000Z' }),
        ok({ id: 'u-1', handledAt: null }),
      ],
    })
    const box = await screen.findByRole('checkbox', { name: 'Обработан: Игорь' })

    fireEvent.click(box)
    await waitFor(() => {
      expect(box).toBeChecked()
    })
    expect(screen.queryByText('новый')).not.toBeInTheDocument()
    fireEvent.click(box)
    await waitFor(() => {
      expect(box).not.toBeChecked()
    })

    const puts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')
    expect(puts.map(([, init]) => init?.body)).toEqual(['{"handled":true}', '{"handled":false}'])
  })

  it('should keep the mark and say so when the server refuses it', async () => {
    openLeads({
      [`GET ${PATH}`]: ok(pageOf([lead()])),
      [`PUT ${PATH}/u-1/handled`]: fail(404, 'LEAD_NOT_FOUND'),
    })
    const box = await screen.findByRole('checkbox', { name: 'Обработан: Игорь' })

    fireEvent.click(box)

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось изменить отметку. Лид не найден')
    expect(box).not.toBeChecked()
  })
})
