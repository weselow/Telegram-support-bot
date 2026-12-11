import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServiceSettingsView } from '../../api/service-settings'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const SETTINGS = 'GET /api/admin/service/settings'
const SAVE = 'PUT /api/admin/service/settings'

const VIEW: ServiceSettingsView = {
  substitutions: { service: 'Чат поддержки', help: '' },
  texts: [
    {
      key: 'webOnboarding.welcome',
      text: 'Здравствуйте! Напишите ваш вопрос.',
      defaultText: 'Здравствуйте! Напишите ваш вопрос.',
      customProjects: 2,
    },
    {
      key: 'welcome',
      text: 'Здравствуйте, {name}! Это поддержка «{site}».',
      defaultText: 'Здравствуйте! Это поддержка {site}.',
      customProjects: 1,
    },
    { key: 'deliveryFailed', text: 'Не дошло.', defaultText: 'Не дошло.', customProjects: 0 },
  ],
  projectCount: 14,
}

function openSettings(server: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('service_owner')), ...server })
  renderApp('/service-settings')
  return fetchMock
}

function bodyOf(fetchMock: ReturnType<typeof fakeServer>, method: string): unknown {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === method)
  const body = call?.[1]?.body
  return typeof body === 'string' ? JSON.parse(body) : undefined
}

describe('ServiceSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show substitutions and texts with how many projects wrote their own', async () => {
    openSettings({ [SETTINGS]: ok(VIEW) })

    expect(await screen.findByLabelText('Название сервиса')).toHaveValue('Чат поддержки')
    expect(screen.getByLabelText('Куда писать о неполадках сервиса')).toHaveValue('')
    expect(screen.getByText('{days}')).toBeInTheDocument()
    expect(screen.getByLabelText('На сайте')).toHaveValue('Здравствуйте! Напишите ваш вопрос.')
    expect(screen.getByText('свой текст у 2 проектов из 14')).toBeInTheDocument()
    expect(screen.getByText('свой текст у 1 проекта из 14')).toBeInTheDocument()
    expect(screen.getByText('везде по умолчанию')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should show loading and then an error with a retry', async () => {
    openSettings({ [SETTINGS]: [fail(500, 'INTERNAL_ERROR'), ok(VIEW)] })

    expect(await screen.findByRole('heading', { level: 1, name: 'Настройки сервиса' })).toBeInTheDocument()
    expect(await screen.findByText(/Не удалось загрузить настройки сервиса/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByLabelText('Название сервиса')).toBeInTheDocument()
  })

  it('should mark an unknown placeholder and not let it be saved', async () => {
    openSettings({ [SETTINGS]: ok(VIEW) })

    const field = await screen.findByLabelText('В Telegram')
    fireEvent.change(field, { target: { value: 'Здравствуйте, {imya}!' } })

    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('В тексте есть подстановка {imya}, которой нет в списке.')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should save texts and substitutions and report it', async () => {
    const saved: ServiceSettingsView = {
      ...VIEW,
      substitutions: { service: 'Чат поддержки', help: '@help_bot' },
    }
    const fetchMock = openSettings({ [SETTINGS]: ok(VIEW), [SAVE]: ok(saved) })

    fireEvent.change(await screen.findByLabelText('Куда писать о неполадках сервиса'), {
      target: { value: '@help_bot' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(bodyOf(fetchMock, 'PUT')).toEqual({
      substitutions: { service: 'Чат поддержки', help: '@help_bot' },
      texts: {
        'webOnboarding.welcome': 'Здравствуйте! Напишите ваш вопрос.',
        welcome: 'Здравствуйте, {name}! Это поддержка «{site}».',
        deliveryFailed: 'Не дошло.',
      },
    })
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('should tell when the server refuses the texts', async () => {
    openSettings({ [SETTINGS]: ok(VIEW), [SAVE]: fail(400, 'INVALID_SERVICE_SETTINGS') })

    fireEvent.change(await screen.findByLabelText('Название сервиса'), { target: { value: 'Чат' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Сервер не принял тексты')
  })

  it('should put the original text back and cancel the changes', async () => {
    openSettings({ [SETTINGS]: ok(VIEW) })

    const field = await screen.findByLabelText('В Telegram')
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть исходный текст' }))
    expect(field).toHaveValue('Здравствуйте! Это поддержка {site}.')

    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
    await waitFor(() => {
      expect(field).toHaveValue('Здравствуйте, {name}! Это поддержка «{site}».')
    })
  })
})
