import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/telegram'
const view = {
  bot: {
    name: 'Поддержка',
    username: 'support_bot',
    status: 'ACTIVE',
    statusChangedAt: '2026-12-01T12:00:00Z',
    connectedAt: '2026-12-01T12:00:00Z',
  },
  group: {
    title: 'Поддержка сайта',
    linkedAt: '2026-12-01T12:00:00Z',
    linkedBy: { name: 'Иван', username: 'ivan' },
    rights: 'ok',
    checkedAt: '2026-12-01T12:00:00Z',
  },
}

function open(answers: Record<string, FakeAnswer | FakeAnswer[]> = {}) {
  const fetchMock = fakeServer({
    'GET /api/admin/me': ok(meOf('owner')),
    [`GET ${PATH}`]: ok(view),
    ...answers,
  })
  renderApp('/projects/5/settings/telegram')
  return fetchMock
}

async function editToken(value = `123456:${'a'.repeat(35)}`) {
  fireEvent.click(await screen.findByRole('button', { name: 'Заменить токен…' }))
  fireEvent.change(screen.getByLabelText('Новый токен бота'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
}

describe('TelegramSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show the working bot and group with the rights', async () => {
    open()
    expect(await screen.findByText('@support_bot')).toBeInTheDocument()
    expect(screen.getByText('Поддержка сайта')).toBeInTheDocument()
    expect(screen.getByText('администратор, управление темами включено')).toBeInTheDocument()
    expect(screen.getByText('Иван (@ivan)')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Привязать другую группу…' })
    ).not.toBeInTheDocument()
  })

  it('should open the token field at once when the token is revoked', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        bot: { ...view.bot, status: 'TOKEN_REVOKED' },
        group: { ...view.group, rights: null },
      }),
    })
    expect(await screen.findByLabelText('Новый токен бота')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Отменить' })).not.toBeInTheDocument()
    expect(screen.getByText(/не можем проверить, пока не работает бот/)).toBeInTheDocument()
  })

  it('should refuse a token of another bot with its name', async () => {
    open({ [`PUT ${PATH}/token`]: fail(409, 'OTHER_BOT') })
    await editToken()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Это токен другого бота. Подойдёт только токен @support_bot'
    )
  })

  it('should replace the token and show the bot working', async () => {
    open({ [`PUT ${PATH}/token`]: ok(view) })
    await editToken()
    expect(await screen.findByText('Токен заменён')).toBeInTheDocument()
    expect(screen.queryByLabelText('Новый токен бота')).not.toBeInTheDocument()
  })

  it('should reject malformed tokens without a request', async () => {
    const fetchMock = open()
    await editToken('не токен')
    expect(await screen.findByRole('alert')).toHaveTextContent('Скопируйте токен целиком')
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0)
  })

  it('should clear the token on cancel', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Заменить токен…' }))
    fireEvent.change(screen.getByLabelText('Новый токен бота'), { target: { value: 'секрет' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
    fireEvent.click(screen.getByRole('button', { name: 'Заменить токен…' }))
    expect(screen.getByLabelText('Новый токен бота')).toHaveValue('')
  })

  it('should show the lost group with the check connection action', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        bot: { ...view.bot, status: 'GROUP_LOST' },
        group: { ...view.group, rights: 'not-in-group' },
      }),
      [`POST ${PATH}/check`]: ok(view),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Бот больше не видит группу')
    expect(screen.getByText(/^бот не видит группу с /)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Проверить связь' }))
    expect(await screen.findByText('Связь проверена')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['not-admin', 'no-topics-right'])(
    'should show missing rights %s with a link to the journal',
    async (rights) => {
      open({ [`GET ${PATH}`]: ok({ ...view, group: { ...view.group, rights } }) })
      expect(await screen.findByRole('heading', { level: 3 })).toHaveTextContent(
        'Бот больше не администратор в группе — обращения не доходят'
      )
      expect(screen.getByText('у бота нет прав')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Открыть журнал' })).toHaveAttribute(
        'href',
        '/projects/5/logs'
      )
    }
  )

  it('should omit the old active timestamp when the bot cannot see the group', async () => {
    open({ [`GET ${PATH}`]: ok({ ...view, group: { ...view.group, rights: 'not-in-group' } }) })
    expect(await screen.findByText('бот не видит группу')).toBeInTheDocument()
    expect(screen.queryByText(/^бот не видит группу с /)).not.toBeInTheDocument()
  })

  it('should show when the bot lost its rights for a lost connection', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        bot: { ...view.bot, status: 'GROUP_LOST' },
        group: { ...view.group, rights: 'not-admin' },
      }),
    })
    expect(await screen.findByText(/^у бота нет прав с /)).toBeInTheDocument()
  })

  it('should offer a check instead of a lost group warning when live rights are ok', async () => {
    open({ [`GET ${PATH}`]: ok({ ...view, bot: { ...view.bot, status: 'GROUP_LOST' } }) })
    expect(await screen.findByText(/^на связи, проверено/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.getByText(
        'Бот снова видит группу. Нажмите «Проверить связь», чтобы обновить состояние.'
      )
    ).toBeInTheDocument()
  })

  it('should send to the wizard when the bot is not connected', async () => {
    open({ [`GET ${PATH}`]: ok({ bot: null, group: null }) })
    expect(await screen.findByRole('link', { name: 'Подключить бота' })).toHaveAttribute(
      'href',
      '/projects/5/setup/bot'
    )
  })

  it('should send to the group step when the group is not linked', async () => {
    open({ [`GET ${PATH}`]: ok({ ...view, group: null }) })
    expect(await screen.findByRole('link', { name: 'Привязать группу' })).toHaveAttribute(
      'href',
      '/projects/5/setup/group'
    )
  })

  it('should say the project is not found for a project of another account', async () => {
    open({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })
    expect(await screen.findByRole('alert')).toHaveTextContent('Проект не найден')
  })

  it('should offer a retry when the settings cannot be loaded', async () => {
    open({ [`GET ${PATH}`]: [fail(500, 'INTERNAL_ERROR'), ok(view)] })
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('@support_bot')).toBeInTheDocument()
  })

  it('should not allow a second replacement while the first is pending', async () => {
    const fetchMock = open({ [`PUT ${PATH}/token`]: ok(view) })
    const normalFetch = fetchMock.getMockImplementation()
    if (!normalFetch) throw new Error('Нет подмены запросов')
    let finish: ((answer: Response) => void) | undefined
    fetchMock.mockImplementation((input, init) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            finish = resolve
          })
        : normalFetch(input, init)
    )
    await editToken()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Проверить' })).toBeDisabled()
    })
    finish?.(new Response(JSON.stringify(ok(view).body), { status: 200 }))
    expect(await screen.findByText('Токен заменён')).toBeInTheDocument()
  })
})
