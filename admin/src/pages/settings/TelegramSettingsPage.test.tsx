import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/telegram'
const view = {
  relink: null,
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
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('should show the working bot and group with the rights', async () => {
    open()
    expect(await screen.findByText('@support_bot')).toBeInTheDocument()
    expect(screen.getByText('Поддержка сайта')).toBeInTheDocument()
    expect(screen.getByText('администратор, управление темами включено')).toBeInTheDocument()
    expect(screen.getByText('Иван (@ivan)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Привязать другую группу…' })).toBeInTheDocument()
  })

  it('should show the code for another group and wait for it', async () => {
    open({
      [`POST ${PATH}/group/code`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          error: null,
        },
      }),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Привязать другую группу…' }))
    expect(await screen.findByText('/connect ABCDEFGH')).toBeInTheDocument()
    expect(screen.getByText('Ждём команду с кодом')).toBeInTheDocument()
    expect(screen.getByText('Поддержка сайта')).toBeInTheDocument()
    expect(screen.getByText('Что изменится')).toBeInTheDocument()
  })

  it('should keep the old group on cancel', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          error: null,
        },
      }),
      [`DELETE ${PATH}/group/code`]: ok(view),
    })
    fireEvent.click(
      await screen.findByRole('button', { name: 'Отменить — оставить прежнюю группу' })
    )
    await waitFor(() => {
      expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Поддержка сайта')).toBeInTheDocument()
  })

  it('should offer a new code when the code expired', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() - 1000).toISOString(),
          error: null,
        },
      }),
    })
    expect(await screen.findByRole('button', { name: 'Получить новый код' })).toBeInTheDocument()
  })

  it.each([
    [1, 'минуту'],
    [2, 'минуты'],
    [5, 'минут'],
    [11, 'минут'],
    [21, 'минуту'],
  ])('should show the minute form for %s', async (minutes, word) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
          error: null,
        },
      }),
    })
    expect(await screen.findByText(`Код действует ещё ${String(minutes)} ${word}.`)).toBeInTheDocument()
  })

  it.each([0, 4000])('should stop polling when the code expires after %s ms', async (lifetime) => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
    })
    const fetchMock = open({
      [`GET ${PATH}`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + lifetime).toISOString(),
          error: null,
        },
      }),
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(lifetime)
    })
    expect(screen.getByRole('button', { name: 'Получить новый код' })).toBeInTheDocument()
    const calls = fetchMock.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000)
    })
    expect(fetchMock.mock.calls).toHaveLength(calls)
  })

  it('should poll every three seconds and show the linked group', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const pending = {
      ...view,
      relink: {
        code: 'ABCDEFGH',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        error: null,
      },
    }
    const fetchMock = open({
      [`GET ${PATH}`]: [
        ok(pending),
        ok({
          ...view,
          group: { ...view.group, title: 'Новая поддержка', linkedAt: '2026-12-11T12:00:00Z' },
        }),
      ],
    })
    expect(await screen.findByText('/connect ABCDEFGH')).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(await screen.findByText('Группа «Новая поддержка» привязана')).toBeInTheDocument()
    expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
    const calls = fetchMock.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(fetchMock.mock.calls).toHaveLength(calls)
  })

  it('should show the shared group error and retry the saved check', async () => {
    const pending = {
      ...view,
      relink: {
        code: 'ABCDEFGH',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        error: 'TOPICS_DISABLED',
      },
    }
    const fetchMock = open({
      [`GET ${PATH}`]: [ok(pending), ok(view)],
      'POST /api/admin/projects/5/wizard/group/check': ok({ status: 'connected' }),
    })
    expect(await screen.findByText('В группе выключены темы')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Проверить снова' }))
    await waitFor(() => {
      expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/projects/5/wizard/group/check',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('should show a request error and keep the code after cancellation fails', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          error: null,
        },
      }),
      [`DELETE ${PATH}/group/code`]: fail(500, 'INTERNAL_ERROR'),
    })
    fireEvent.click(
      await screen.findByRole('button', { name: 'Отменить — оставить прежнюю группу' })
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('/connect ABCDEFGH')).toBeInTheDocument()
  })

  it('should ignore a late poll after the code is cancelled', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const pending = {
      ...view,
      relink: {
        code: 'ABCDEFGH',
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        error: null,
      },
    }
    const fetchMock = open({
      [`GET ${PATH}`]: ok(pending),
      [`DELETE ${PATH}/group/code`]: ok(view),
    })
    expect(await screen.findByText('/connect ABCDEFGH')).toBeInTheDocument()
    let completePoll: (value: Response) => void = () => {
      throw new Error('Опрос не начат')
    }
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          completePoll = resolve
        })
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить — оставить прежнюю группу' }))
    await waitFor(() => {
      expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
    })
    await act(async () => {
      completePoll(new Response(JSON.stringify({ success: true, data: pending }), { status: 200 }))
      await Promise.resolve()
    })
    expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
    expect(screen.getByText('Поддержка сайта')).toBeInTheDocument()
  })

  it('should disable relinking until the revoked token is replaced', async () => {
    open({ [`GET ${PATH}`]: ok({ ...view, bot: { ...view.bot, status: 'TOKEN_REVOKED' } }) })
    expect(await screen.findByRole('button', { name: 'Привязать другую группу…' })).toBeDisabled()
    expect(screen.getByText('Сначала замените токен')).toBeInTheDocument()
  })

  it('should send an unlinked group with a wizard code to the wizard', async () => {
    open({
      [`GET ${PATH}`]: ok({
        ...view,
        group: null,
        relink: {
          code: 'ABCDEFGH',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          error: null,
        },
      }),
    })
    expect(await screen.findByRole('link', { name: 'Привязать группу' })).toHaveAttribute(
      'href',
      '/projects/5/setup/group'
    )
    expect(screen.queryByText('/connect ABCDEFGH')).not.toBeInTheDocument()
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
    'should show the missing rights %s with a link to the journal',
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
