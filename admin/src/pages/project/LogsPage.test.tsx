import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogItem, LogPage } from '../../api/logs'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/logs'
/** 11:05 по Саратову (UTC+4) */
const NOW = new Date('2026-12-11T07:05:00Z')

function event(overrides: Partial<LogItem> = {}): LogItem {
  return {
    id: 'e-1',
    severity: 'ERROR',
    kind: 'DELIVERY',
    code: 'DELIVERY_FAILED',
    message: 'Не удалось доставить сообщение. Проверьте подключение бота и группы.',
    repeatCount: 3,
    lastOccurredAt: '2026-12-11T10:07:00Z',
    userId: null,
    ...overrides,
  }
}

function lostGroup(): LogItem {
  return event({
    id: 'e-2',
    kind: 'GROUP',
    code: 'GROUP_ACCESS_LOST',
    message: 'Бот потерял доступ к группе поддержки. Проверьте права бота.',
    repeatCount: 1,
    lastOccurredAt: '2026-12-11T10:02:00Z',
  })
}

function rateLimited(): LogItem {
  return event({
    id: 'e-3',
    severity: 'WARNING',
    code: 'RATE_LIMITED',
    message: 'Telegram временно ограничил отправку сообщений.',
    repeatCount: 1,
    lastOccurredAt: '2026-12-11T07:20:00Z',
  })
}

function foreignOrigin(): LogItem {
  return event({
    id: 'e-4',
    severity: 'WARNING',
    kind: 'WIDGET',
    code: 'WIDGET_FOREIGN_ORIGIN',
    message: 'Виджет открыт с домена, которого нет в настройках проекта.',
    repeatCount: 1,
    lastOccurredAt: '2026-12-10T14:40:00Z',
  })
}

function timingChanged(): LogItem {
  return event({
    id: 'e-5',
    severity: 'INFO',
    kind: 'SETTINGS',
    code: 'TIMING_SETTINGS_CHANGED',
    message: 'Сроки обработки обращений изменены.',
    repeatCount: 1,
    lastOccurredAt: '2026-12-08T08:00:00Z',
  })
}

function pageOf(items: LogItem[], extra: Partial<LogPage> = {}): LogPage {
  return { items, total: items.length, page: 1, pageSize: 20, errorCount: 0, timezone: 'Europe/Saratov', ...extra }
}

function openLogs(answers: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  const app = renderApp('/projects/5/logs')
  return { fetchMock, ...app }
}

function requested(fetchMock: ReturnType<typeof fakeServer>): string[] {
  return fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${typeof input === 'string' ? input : ''}`)
}

describe('LogsPage', () => {
  beforeEach(() => {
    // Подменены только часы: экран ждёт настоящих таймеров
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('should show events by day with importance, kind, repeats and an explanation for an error', async () => {
    openLogs({
      [`GET ${PATH}`]: ok(pageOf([event(), lostGroup(), rateLimited(), foreignOrigin(), timingChanged()], { errorCount: 2 })),
    })

    expect(await screen.findByRole('heading', { level: 1, name: 'Журнал' })).toBeInTheDocument()
    const rows = await screen.findAllByRole('listitem')
    expect(screen.getByText(/Время — Саратов \(UTC\+4\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('combobox', { name: 'Вид записи' })).toHaveValue('')
    expect(screen.getByRole('combobox', { name: 'Период' })).toHaveValue('30d')
    expect(screen.getByText('Храним 30 дней')).toBeInTheDocument()

    expect(rows).toHaveLength(5)
    const [failed, group, limited, foreign, timing] = rows as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ]
    const dayTitles = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(dayTitles).toEqual(['Сегодня, 11 декабря', 'Вчера, 10 декабря', '8 декабря'])

    expect(within(failed).getByText('14:07')).toBeInTheDocument()
    expect(failed).toHaveTextContent('Ошибка · Доставка · 3 раза')
    expect(failed).toHaveTextContent('Почему это важно: Сотрудники не увидели сообщение посетителя')
    expect(failed).toHaveTextContent('Что сделать: Проверьте, что бот запущен')
    expect(within(failed).getByText('Почему это важно и что сделать').closest('details')).not.toHaveAttribute('open')

    expect(within(group).getByText('14:02')).toBeInTheDocument()
    expect(group).toHaveTextContent('Ошибка · Группа')
    expect(within(group).getByText('Почему это важно и что сделать')).toBeInTheDocument()

    expect(within(limited).getByText('11:20')).toBeInTheDocument()
    expect(limited).toHaveTextContent('Предупреждение · Доставка · делать ничего не нужно')
    expect(within(limited).queryByText('Почему это важно и что сделать')).not.toBeInTheDocument()

    expect(within(foreign).getByText('18:40')).toBeInTheDocument()
    expect(within(foreign).getByRole('link', { name: 'добавить домен' })).toHaveAttribute('href', '/projects/5/settings/site')

    expect(within(timing).getByText('12:00')).toBeInTheDocument()
    expect(timing).toHaveTextContent('Событие · Настройки')
    expect(within(timing).getByRole('link', { name: 'открыть сроки' })).toHaveAttribute('href', '/projects/5/settings/timing')

    expect(screen.getByText('1–5 из 5')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '← Назад' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Дальше →' })).toBeDisabled()
    expect(screen.queryByText(/ошибок не было/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Найдено/)).not.toBeInTheDocument()
  })

  it('should send each known error to the screen where it is fixed and leave an unknown one unexplained', async () => {
    openLogs({
      [`GET ${PATH}`]: ok(
        pageOf(
          [
            event({ id: 'e-token', kind: 'BOT', code: 'TOKEN_REVOKED', message: 'Токен бота отозван. Подключите бота снова.' }),
            lostGroup(),
            event(),
            event({ id: 'e-new', code: 'SOMETHING_NEW', message: 'Незнакомая ошибка.' }),
          ],
          { errorCount: 4 },
        ),
      ),
    })

    const rows = await screen.findAllByRole('listitem')
    const [token, group, delivery, unknown] = rows as [HTMLElement, HTMLElement, HTMLElement, HTMLElement]

    expect(within(token).getByText(/Получите у @BotFather новый токен бота/)).toBeInTheDocument()
    expect(within(token).getByRole('link', { name: '«Бот»' })).toHaveAttribute('href', '/projects/5/setup/bot')
    expect(within(group).getByRole('link', { name: '«Группа»' })).toHaveAttribute('href', '/projects/5/setup/group')
    expect(within(delivery).getByRole('link', { name: '«Обращения»' })).toHaveAttribute('href', '/projects/5/tickets')
    expect(unknown).toHaveTextContent('Незнакомая ошибка.')
    expect(within(unknown).queryByText('Почему это важно и что сделать')).not.toBeInTheDocument()
  })

  it('should link an event to its ticket and not count a single occurrence', async () => {
    openLogs({ [`GET ${PATH}`]: ok(pageOf([event({ userId: 'u-7', repeatCount: 1 })], { errorCount: 1 })) })

    const [row] = (await screen.findAllByRole('listitem')) as [HTMLElement]

    expect(within(row).getByRole('link', { name: 'открыть обращение' })).toHaveAttribute('href', '/projects/5/tickets/u-7')
    expect(row).toHaveTextContent('Ошибка · Доставка')
    expect(row).not.toHaveTextContent(/\d+ раз/)
  })

  it('should show loading while the log is on its way', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
    const answerMe = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((input, init) =>
      input === PATH ? new Promise<Response>(() => undefined) : (answerMe?.(input, init) ?? Promise.reject(new Error('no fetch'))),
    )
    renderApp('/projects/5/logs')

    expect(await screen.findByText('Загружаем журнал…')).toHaveAttribute('role', 'status')
  })

  it('should say the log is empty and offer to go to the summary', async () => {
    openLogs({ [`GET ${PATH}`]: ok(pageOf([])) })

    expect(await screen.findByRole('heading', { name: 'В журнале пока пусто' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'На сводку' })).toHaveAttribute('href', '/projects/5/summary')
    expect(screen.queryByRole('button', { name: 'Ошибки' })).not.toBeInTheDocument()
    expect(screen.queryByText(/ошибок не было/)).not.toBeInTheDocument()
  })

  it('should say there were no errors above the events of the period', async () => {
    openLogs({ [`GET ${PATH}`]: ok(pageOf([timingChanged()], { errorCount: 0 })) })

    expect(await screen.findByText('За 30 дней ошибок не было')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Бот на связи, группа привязана, все сообщения посетителей дошли до сотрудников. Ниже — обычные события проекта.',
    )
    expect(screen.getByText('Сроки обработки обращений изменены.')).toBeInTheDocument()
  })

  it('should count errors for the caption when only errors are selected', async () => {
    const { fetchMock } = openLogs({
      [`GET ${PATH}`]: ok(pageOf([event(), lostGroup(), rateLimited()], { errorCount: 2 })),
      [`GET ${PATH}?severity=ERROR`]: ok(pageOf([event(), lostGroup()], { errorCount: 2 })),
    })
    await screen.findByText('Telegram временно ограничил отправку сообщений.')

    fireEvent.click(screen.getByRole('button', { name: 'Ошибки' }))

    expect(await screen.findByText('Найдено 2 ошибки за 30 дней.')).toBeInTheDocument()
    expect(screen.queryByText('Telegram временно ограничил отправку сообщений.')).not.toBeInTheDocument()
    expect(screen.getByText('1–2 из 2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ошибки' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'false')
    expect(requested(fetchMock)).toContain(`GET ${PATH}?severity=ERROR`)
  })

  it('should filter by kind and period', async () => {
    const { fetchMock } = openLogs({
      [`GET ${PATH}`]: ok(pageOf([event()], { errorCount: 1 })),
      [`GET ${PATH}?kind=DELIVERY`]: ok(pageOf([event()], { errorCount: 1 })),
      [`GET ${PATH}?kind=DELIVERY&period=7d`]: ok(pageOf([event()], { errorCount: 1 })),
    })
    await screen.findByText('1–1 из 1')

    fireEvent.change(screen.getByRole('combobox', { name: 'Вид записи' }), { target: { value: 'DELIVERY' } })
    await waitFor(() => {
      expect(requested(fetchMock)).toContain(`GET ${PATH}?kind=DELIVERY`)
    })

    fireEvent.change(screen.getByRole('combobox', { name: 'Период' }), { target: { value: '7d' } })
    await waitFor(() => {
      expect(requested(fetchMock)).toContain(`GET ${PATH}?kind=DELIVERY&period=7d`)
    })
  })

  it('should name the chosen period in the no-errors notice', async () => {
    openLogs({
      [`GET ${PATH}`]: ok(pageOf([timingChanged()], { errorCount: 0 })),
      [`GET ${PATH}?period=today`]: ok(pageOf([timingChanged()], { errorCount: 0 })),
    })
    await screen.findByText('За 30 дней ошибок не было')

    fireEvent.change(screen.getByRole('combobox', { name: 'Период' }), { target: { value: 'today' } })

    expect(await screen.findByText('Сегодня ошибок не было')).toBeInTheDocument()
    expect(screen.queryByText('За 30 дней ошибок не было')).not.toBeInTheDocument()
  })

  it('should offer to reset an empty filter result', async () => {
    const { fetchMock } = openLogs({
      [`GET ${PATH}`]: ok(pageOf([event()], { errorCount: 1 })),
      [`GET ${PATH}?severity=WARNING`]: ok(pageOf([], { errorCount: 1 })),
    })
    await screen.findByText('1–1 из 1')

    fireEvent.click(screen.getByRole('button', { name: 'Предупреждения' }))

    expect(await screen.findByRole('heading', { name: 'По такому отбору ничего не нашлось' })).toBeInTheDocument()
    expect(requested(fetchMock)).toContain(`GET ${PATH}?severity=WARNING`)
    expect(screen.queryByText(/ошибок не было/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить отбор' }))

    expect(await screen.findByText('1–1 из 1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
    // Список без отбора спросили заново
    expect(requested(fetchMock).filter((url) => url === `GET ${PATH}`)).toHaveLength(2)
  })

  it('should not promise events below when only errors are selected and there are none', async () => {
    openLogs({
      [`GET ${PATH}`]: ok(pageOf([timingChanged()], { errorCount: 0 })),
      [`GET ${PATH}?severity=ERROR`]: ok(pageOf([], { errorCount: 0 })),
    })
    await screen.findByText('За 30 дней ошибок не было')

    fireEvent.click(screen.getByRole('button', { name: 'Ошибки' }))

    expect(await screen.findByRole('heading', { name: 'По такому отбору ничего не нашлось' })).toBeInTheDocument()
    const notice = screen.getByText('За 30 дней ошибок не было').closest('[role="status"]')
    expect(notice).toHaveTextContent('дошли до сотрудников.')
    expect(notice).not.toHaveTextContent('Ниже — обычные события проекта.')
    expect(screen.getByRole('button', { name: 'Ошибки' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('should page forward and back', async () => {
    const { fetchMock } = openLogs({
      [`GET ${PATH}`]: ok(pageOf([event()], { total: 25, errorCount: 25 })),
      [`GET ${PATH}?page=2`]: ok(pageOf([timingChanged()], { total: 25, page: 2, errorCount: 25 })),
    })
    await screen.findByText('1–1 из 25')
    expect(screen.getByRole('button', { name: '← Назад' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Дальше →' }))

    expect(await screen.findByText('Сроки обработки обращений изменены.')).toBeInTheDocument()
    expect(screen.getByText('21–21 из 25')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Дальше →' })).toBeDisabled()
    expect(requested(fetchMock)).toContain(`GET ${PATH}?page=2`)

    fireEvent.click(screen.getByRole('button', { name: '← Назад' }))

    expect(await screen.findByText('1–1 из 25')).toBeInTheDocument()
  })

  it('should go back to the first page when the filter changes', async () => {
    const { fetchMock } = openLogs({
      [`GET ${PATH}`]: ok(pageOf([event()], { total: 25, errorCount: 25 })),
      [`GET ${PATH}?page=2`]: ok(pageOf([timingChanged()], { total: 25, page: 2, errorCount: 25 })),
      [`GET ${PATH}?severity=INFO`]: ok(pageOf([timingChanged()], { total: 1, errorCount: 25 })),
    })
    await screen.findByText('1–1 из 25')
    fireEvent.click(screen.getByRole('button', { name: 'Дальше →' }))
    await screen.findByText('21–21 из 25')

    fireEvent.click(screen.getByRole('button', { name: 'События' }))

    expect(await screen.findByText('1–1 из 1')).toBeInTheDocument()
    expect(requested(fetchMock)).toContain(`GET ${PATH}?severity=INFO`)
  })

  it('should show an error with a retry that loads again', async () => {
    openLogs({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(pageOf([timingChanged()]))] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить журнал.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByText('Сроки обработки обращений изменены.')).toBeInTheDocument()
  })

  it('should say the project is not found for a project of another account', async () => {
    openLogs({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })

    expect(await screen.findByRole('alert')).toHaveTextContent('Проект не найден')
  })
})
