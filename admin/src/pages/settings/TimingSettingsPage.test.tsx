import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SeniorCandidate, TimingSettings, TimingView } from '../../api/timing'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/timing'

const DEFAULTS = {
  firstReminderMinutes: 10,
  secondReminderMinutes: 30,
  escalationMinutes: 120,
  autocloseDays: 7,
  timezone: 'Europe/Saratov',
}

const OWNER: SeniorCandidate = {
  tgUserId: '111',
  name: 'Виктор',
  username: 'viktor',
  isOwner: true,
  inGroup: true,
  canMessage: true,
}
const OLGA: SeniorCandidate = {
  tgUserId: '222',
  name: 'Ольга',
  username: 'olga_support',
  isOwner: false,
  inGroup: true,
  canMessage: true,
}
const ANNA: SeniorCandidate = {
  tgUserId: '333',
  name: 'Анна',
  username: 'anna_manager',
  isOwner: false,
  inGroup: true,
  canMessage: false,
}

function view(settings: Partial<TimingSettings> = {}, seniors = [OWNER, OLGA, ANNA]): TimingView {
  return {
    settings: { ...DEFAULTS, escalationTgUserId: '111', ...settings },
    defaults: DEFAULTS,
    seniors,
    botUsername: 'mebel_dom_support_bot',
  }
}

function openTiming(answers: Record<string, FakeAnswer | FakeAnswer[]>, project = '5') {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  renderApp(`/projects/${project}/settings/timing`)
  return fetchMock
}

function sent(fetchMock: ReturnType<typeof fakeServer>, method: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]): unknown => (typeof init?.body === 'string' ? JSON.parse(init.body) : undefined))
}

describe('TimingSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show the terms, the senior and the time scale of the project', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view()) })

    expect(await screen.findByLabelText('Первое напоминание')).toHaveValue(10)
    expect(screen.getByLabelText('Второе напоминание')).toHaveValue(30)
    expect(screen.getByLabelText('Сообщение старшему')).toHaveValue(120)
    expect(screen.getByText('— это 2 часа')).toBeInTheDocument()
    expect(screen.getByLabelText('Кто старший')).toHaveValue('111')
    expect(screen.getByRole('option', { name: 'Виктор (@viktor) — вы' })).toBeInTheDocument()
    expect(screen.getByLabelText('Закрывать обращение, если посетитель молчит')).toHaveValue(7)
    expect(screen.getByLabelText('Ваш город')).toHaveValue('Europe/Saratov')
    expect(screen.getByText(/^Сейчас у вас \d\d:\d\d, \d+ \S+\.$/)).toBeInTheDocument()
    const scale = screen.getByRole('list', { name: 'Порядок напоминаний' })
    expect(within(scale).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '0 минпосетитель написал',
      '10 минпервое напоминание',
      '30 минвторое напоминание',
      '2 чсообщение старшему',
    ])
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should not let choose a senior who has not pressed Start and explain why', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view()) })

    const anna = await screen.findByRole('option', { name: 'Анна (@anna_manager) — ещё не открыл(а) бота' })
    expect(anna).toBeDisabled()
    expect(screen.getByLabelText('Кто старший')).toHaveAccessibleDescription(
      /хотя бы раз открыл @mebel_dom_support_bot и нажал «Старт»/,
    )
    expect(screen.getByText(/Бот может написать этому человеку/)).toBeInTheDocument()
  })

  it('should warn when the saved senior has not pressed Start', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view({ escalationTgUserId: '333' })) })

    expect(await screen.findByText(/Этот человек ещё не нажал «Старт» у бота/)).toBeInTheDocument()
    expect(screen.getByLabelText('Кто старший')).toHaveValue('333')
  })

  it('should say the readiness is unknown when the bot could not check it', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view({}, [{ ...OWNER, canMessage: null }])) })

    expect(await screen.findByText(/Не удалось проверить, может ли бот написать/)).toBeInTheDocument()
  })

  it('should explain that all admins get the message when nobody can be chosen', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view({ escalationTgUserId: null }, [])) })

    expect(await screen.findByText(/бот напишет всем администраторам группы/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Кто старший')).not.toBeInTheDocument()
  })

  it('should show the order error at once and not let save when the second goes before the first', async () => {
    const fetchMock = openTiming({ [`GET ${PATH}`]: ok(view()) })

    fireEvent.change(await screen.findByLabelText('Второе напоминание'), { target: { value: '5' } })

    expect(screen.getByText('Второе напоминание (5 минут) стоит раньше первого (10 минут).')).toBeInTheDocument()
    expect(screen.getByText(/укажите здесь больше 10 минут/)).toBeInTheDocument()
    expect(screen.getByLabelText('Второе напоминание')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(screen.getByText('Сохранить нельзя, пока сроки стоят не по порядку.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Порядок напоминаний' })).not.toBeInTheDocument()
    fireEvent.submit(screen.getByRole('button', { name: 'Сохранить' }))
    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should refuse the senior message not later than the second reminder', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view()) })

    fireEvent.change(await screen.findByLabelText('Сообщение старшему'), { target: { value: '30' } })

    expect(screen.getByText('Сообщение старшему (30 минут) совпадает с вторым напоминанием (30 минут).')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should show a range error only after an attempt to save', async () => {
    const fetchMock = openTiming({ [`GET ${PATH}`]: ok(view()) })

    fireEvent.change(await screen.findByLabelText('Закрывать обращение, если посетитель молчит'), {
      target: { value: '0' },
    })
    expect(screen.queryByText(/Укажите целое число дней/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(screen.getByText('Укажите целое число дней от 1 до 365.')).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([])
  })

  it('should save the new terms, the senior and the time zone', async () => {
    const saved = view({ firstReminderMinutes: 5, escalationTgUserId: '222', timezone: 'Asia/Omsk' })
    const fetchMock = openTiming({ [`GET ${PATH}`]: ok(view()), [`PUT ${PATH}`]: ok(saved) })

    fireEvent.change(await screen.findByLabelText('Первое напоминание'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Кто старший'), { target: { value: '222' } })
    fireEvent.change(screen.getByLabelText('Ваш город'), { target: { value: 'Asia/Omsk' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(screen.getByText(/Новые сроки действуют для обращений, которые придут с этой минуты/)).toBeInTheDocument()
    expect(sent(fetchMock, 'PUT')).toEqual([
      { ...DEFAULTS, firstReminderMinutes: 5, timezone: 'Asia/Omsk', escalationTgUserId: '222' },
    ])
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should return the defaults through the server', async () => {
    const fetchMock = openTiming({
      [`GET ${PATH}`]: ok(view({ firstReminderMinutes: 5, timezone: 'Asia/Omsk' })),
      [`DELETE ${PATH}`]: ok(view()),
    })

    expect(await screen.findByLabelText('Первое напоминание')).toHaveValue(5)
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть значения по умолчанию' }))

    expect(await screen.findByRole('heading', { name: 'Вернули значения по умолчанию' })).toBeInTheDocument()
    expect(screen.getByLabelText('Первое напоминание')).toHaveValue(10)
    expect(screen.getByLabelText('Ваш город')).toHaveValue('Europe/Saratov')
    expect(sent(fetchMock, 'DELETE')).toHaveLength(1)
  })

  it('should return the saved values on cancel', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view()) })

    fireEvent.change(await screen.findByLabelText('Первое напоминание'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(screen.getByLabelText('Первое напоминание')).toHaveValue(10)
  })

  it('should show the reason when the server refuses the order', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view()), [`PUT ${PATH}`]: fail(400, 'TIMING_ORDER') })

    fireEvent.change(await screen.findByLabelText('Первое напоминание'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Сроки должны идти по порядку')
  })

  it('should keep a saved time zone that is not in the list of cities', async () => {
    openTiming({ [`GET ${PATH}`]: ok(view({ timezone: 'Europe/Berlin' })) })

    expect(await screen.findByLabelText('Ваш город')).toHaveValue('Europe/Berlin')
  })

  it('should say the project is not found for a project of another account', async () => {
    openTiming({ 'GET /api/admin/projects/7/timing': fail(404, 'PROJECT_NOT_FOUND') }, '7')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проект не найден: его нет или он принадлежит другому аккаунту.',
    )
  })

  it('should offer a retry when the terms cannot be loaded', async () => {
    openTiming({ [`GET ${PATH}`]: [fail(500, 'INTERNAL_ERROR'), ok(view())] })

    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))

    await waitFor(() => {
      expect(screen.getByLabelText('Первое напоминание')).toHaveValue(10)
    })
  })
})
