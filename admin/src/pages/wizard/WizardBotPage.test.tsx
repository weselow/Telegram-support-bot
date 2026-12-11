import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Wizard } from '../../api/wizard'
import { fail, fakeServer, meOf, ok, renderApp } from '../../test/render-app'

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0'
const HEADING = 'Бот, который будет передавать сообщения'
const SAVE_KEY = 'PUT /api/admin/projects/7/wizard/bot'

function wizardOf(overrides: Partial<Wizard> = {}): Wizard {
  return {
    projectId: 7,
    name: 'Мебель Дом',
    domains: ['mebel-dom.example'],
    steps: { site: true, bot: false, group: false, snippet: false, 'first-message': false },
    current: 'bot',
    bot: null,
    ...overrides,
  }
}

const CONNECTED = wizardOf({
  steps: { site: true, bot: true, group: false, snippet: false, 'first-message': false },
  current: 'group',
  bot: { username: 'mebel_dom_support_bot', name: 'Поддержка Мебель Дом' },
})

type FetchMock = ReturnType<typeof fakeServer>

function callsTo(fetchMock: FetchMock, key: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => typeof url === 'string' && `${init?.method ?? 'GET'} ${url}` === key,
  )
}

async function openStep(server: Record<string, ReturnType<typeof ok> | undefined>) {
  const fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    'GET /api/admin/projects/7/wizard': ok(wizardOf()),
    ...server,
  })
  const app = renderApp('/projects/7/setup/bot')
  await screen.findByRole('heading', { name: HEADING })
  return { fetchMock, ...app }
}

function enterToken(value: string) {
  fireEvent.change(screen.getByLabelText('Токен бота'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
}

describe('WizardBotPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should send the token, show the connected bot and lead on to the group step', async () => {
    const { fetchMock } = await openStep({ [SAVE_KEY]: ok(CONNECTED) })
    expect(screen.getByRole('button', { name: 'Дальше' })).toBeDisabled()

    enterToken(` ${TOKEN} `)

    expect(await screen.findByRole('heading', { name: 'Бот @mebel_dom_support_bot найден и подключён' })).toBeInTheDocument()
    const body = callsTo(fetchMock, SAVE_KEY)[0]?.[1]?.body
    expect(typeof body === 'string' ? JSON.parse(body) : undefined).toEqual({ token: TOKEN })
    expect(screen.getByText(/Имя бота — «Поддержка Мебель Дом»/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Токен бота')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Дальше: группа →' })).toHaveAttribute('href', '/projects/7/setup/group')
    const steps = screen.getAllByRole('listitem')
    expect(steps[1]).toHaveClass('now')
    expect(steps[1]).toHaveTextContent('@mebel_dom_support_bot')
  })

  it('should explain a bot address entered instead of the token and send nothing', async () => {
    const { fetchMock } = await openStep({})

    enterToken('mebel_dom_support_bot')

    expect(await screen.findByRole('alert')).toHaveTextContent('Это не похоже на токен')
    expect(screen.getByLabelText('Токен бота')).toHaveAttribute('aria-invalid', 'true')
    expect(callsTo(fetchMock, SAVE_KEY)).toHaveLength(0)
  })

  it.each([
    [400, 'TOKEN_REJECTED', 'Telegram не принял этот токен', true],
    [409, 'BOT_TAKEN', 'Этот бот уже подключён к другому проекту', true],
    [502, 'TELEGRAM_UNAVAILABLE', 'Telegram не ответил', false],
    [502, 'WEBHOOK_FAILED', 'Бот найден, но подключить его не вышло', false],
    [500, 'INTERNAL_ERROR', 'Не получилось подключить бота', false],
  ])('should explain the refusal %i %s and stay on the step', async (status, code, title, badToken) => {
    await openStep({ [SAVE_KEY]: fail(status, code) })

    enterToken(TOKEN)

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('heading', { name: title })).toBeInTheDocument()
    expect(screen.getByLabelText('Токен бота')).toHaveValue(TOKEN)
    if (badToken) {
      expect(screen.getByLabelText('Токен бота')).toHaveAttribute('aria-invalid', 'true')
    } else {
      expect(screen.getByLabelText('Токен бота')).not.toHaveAttribute('aria-invalid')
    }
    expect(screen.getByRole('button', { name: 'Дальше' })).toBeDisabled()
  })

  it('should hide the refusal once the token is edited', async () => {
    await openStep({})
    enterToken('mebel_dom_support_bot')
    await screen.findByRole('alert')

    fireEvent.change(screen.getByLabelText('Токен бота'), { target: { value: TOKEN } })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('should open a connected bot as done and let another bot be connected', async () => {
    fakeServer({
      'GET /api/admin/me': ok(meOf('owner')),
      'GET /api/admin/projects/7/wizard': ok(CONNECTED),
    })
    renderApp('/projects/7/setup/bot')
    await screen.findByRole('heading', { name: 'Бот @mebel_dom_support_bot найден и подключён' })

    fireEvent.click(screen.getByRole('button', { name: 'Подключить другого бота' }))

    expect(screen.getByLabelText('Токен бота')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Дальше' })).toBeDisabled()
  })
})
