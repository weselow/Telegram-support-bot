import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WidgetSettings, WidgetSettingsView } from '../../api/widget-settings'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/widget-settings'

const DEFAULTS: WidgetSettings = {
  useBotIdentity: true,
  operatorName: '',
  color: '#0066cc',
  position: 'right',
  variant: 'auto',
  greeting: '',
  sound: true,
  notifications: true,
  autoOpen: false,
}

function view(settings: Partial<WidgetSettings> = {}): WidgetSettingsView {
  return {
    settings: { ...DEFAULTS, ...settings },
    bot: { name: 'Поддержка Мебель Дом', avatarUrl: '/api/chat/bot-avatar?key=pk_1' },
    defaultGreeting: 'Здравствуйте! Это Мебель Дом.',
  }
}

function openWidgetSettings(answers: Record<string, FakeAnswer | FakeAnswer[]>, project = '5') {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  renderApp(`/projects/${project}/settings/widget`)
  return fetchMock
}

function preview(): HTMLElement {
  return screen.getByRole('img', { name: /^Образец/ })
}

function savedBody(fetchMock: ReturnType<typeof fakeServer>): unknown {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
  const body = call?.[1]?.body
  return typeof body === 'string' ? JSON.parse(body) : undefined
}

describe('WidgetSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show the bot name and the standard look of a project without settings', async () => {
    openWidgetSettings({ [`GET ${PATH}`]: ok(view()) })

    expect(await screen.findByRole('heading', { name: 'Как выглядит чат на сайте' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Брать имя и картинку у бота/ })).toBeChecked()
    expect(screen.getByLabelText('Имя оператора')).toHaveValue('Поддержка Мебель Дом')
    expect(screen.getByLabelText('Имя оператора')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'синий, как раньше, #0066cc' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(preview()).toHaveAccessibleName(
      'Образец: страница сайта с открытым чатом «Поддержка Мебель Дом», окно по ширине экрана, кнопка справа внизу'
    )
  })

  it('should change the preview at once and save the color without touching the embed code', async () => {
    const fetchMock = openWidgetSettings({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: ok({ ...DEFAULTS, color: '#0f766e', position: 'left' }),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'зелёный, #0f766e' }))
    fireEvent.click(screen.getByRole('button', { name: 'Слева внизу' }))

    expect(preview().style.getPropertyValue('--pv')).toBe('#0f766e')
    expect(preview()).toHaveClass('left')
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(savedBody(fetchMock)).toEqual({ ...DEFAULTS, color: '#0f766e', position: 'left' })
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should prefill the own name with the bot name and show its first letter', async () => {
    openWidgetSettings({ [`GET ${PATH}`]: ok(view()) })

    fireEvent.click(await screen.findByRole('checkbox', { name: /Брать имя и картинку у бота/ }))
    const name = screen.getByLabelText('Имя оператора')
    fireEvent.change(name, { target: { value: 'Анна' } })

    expect(name).toBeEnabled()
    expect(within(preview()).getByText('Анна')).toBeInTheDocument()
    expect(within(preview()).getByText('А')).toBeInTheDocument()
  })

  it('should not save an empty own name or a broken color and say what is wrong', async () => {
    const fetchMock = openWidgetSettings({ [`GET ${PATH}`]: ok(view({ useBotIdentity: false, operatorName: 'Анна' })) })

    fireEvent.change(await screen.findByLabelText('Имя оператора'), { target: { value: ' ' } })
    fireEvent.change(screen.getByLabelText('Цвет шапки и кнопки'), { target: { value: '#12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByText('Напишите имя или включите «Брать имя и картинку у бота».')).toBeInTheDocument()
    expect(screen.getByText('Код цвета — решётка и шесть знаков, например #0f766e.')).toBeInTheDocument()
    expect(screen.getByLabelText('Цвет шапки и кнопки')).toHaveAttribute('aria-invalid', 'true')
    expect(savedBody(fetchMock)).toBeUndefined()
  })

  it('should show the standard greeting of the project in the preview while the greeting is empty', async () => {
    openWidgetSettings({ [`GET ${PATH}`]: ok(view()) })

    const greeting = await screen.findByLabelText('Приветствие')
    expect(greeting).toHaveAccessibleDescription(/Пусто — стандартное приветствие/)
    expect(within(preview()).getByText('Здравствуйте! Это Мебель Дом.')).toBeInTheDocument()

    fireEvent.change(greeting, { target: { value: 'Я Анна, чем помочь?' } })
    expect(within(preview()).getByText('Я Анна, чем помочь?')).toBeInTheDocument()
    expect(within(preview()).queryByText('Здравствуйте! Это Мебель Дом.')).not.toBeInTheDocument()

    fireEvent.change(greeting, { target: { value: '   ' } })
    expect(within(preview()).getByText('Здравствуйте! Это Мебель Дом.')).toBeInTheDocument()
  })

  it('should return the saved settings on cancel', async () => {
    openWidgetSettings({ [`GET ${PATH}`]: ok(view({ greeting: 'Здравствуйте!' })) })

    const greeting = await screen.findByLabelText('Приветствие')
    fireEvent.change(greeting, { target: { value: 'Другое' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(greeting).toHaveValue('Здравствуйте!')
    expect(within(preview()).getByText('Здравствуйте!')).toBeInTheDocument()
  })

  it('should show the save error and keep the draft', async () => {
    openWidgetSettings({
      [`GET ${PATH}`]: ok(view()),
      [`PUT ${PATH}`]: fail(500, 'INTERNAL_ERROR'),
    })

    fireEvent.click(await screen.findByRole('checkbox', { name: /Звук нового сообщения/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось сохранить.')
    expect(screen.getByRole('checkbox', { name: /Звук нового сообщения/ })).not.toBeChecked()
  })

  it('should say the project is not found for a project of another account', async () => {
    openWidgetSettings({ 'GET /api/admin/projects/7/widget-settings': fail(404, 'PROJECT_NOT_FOUND') }, '7')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проект не найден: его нет или он принадлежит другому аккаунту.'
    )
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
  })

  it('should offer a retry when loading fails', async () => {
    openWidgetSettings({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(view())] })

    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Как выглядит чат на сайте' })).toBeInTheDocument()
    })
  })
})
