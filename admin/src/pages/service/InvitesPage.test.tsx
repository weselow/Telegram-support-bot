import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServiceAccounts } from '../../api/invites'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const LIST = 'GET /api/admin/service/accounts'

const FULL: ServiceAccounts = {
  applications: [
    {
      id: 4,
      tgUsername: 'olga_kuhni',
      name: 'Ольга',
      requestSite: 'kuhni-volga.example',
      requestNote: 'Делаем кухни на заказ',
      createdAt: '2026-11-29T11:48:00.000Z',
    },
    {
      id: 5,
      tgUsername: 'dveri_saratov',
      name: null,
      requestSite: 'dveri.example',
      requestNote: null,
      createdAt: '2026-11-28T16:05:00.000Z',
    },
  ],
  accounts: [
    {
      id: 1,
      tgUsername: 'viktor',
      name: 'Виктор',
      status: 'APPROVED',
      isServiceOwner: true,
      projectCount: 3,
      projectLimit: 5,
      lastLoginAt: '2026-12-10T13:10:00.000Z',
    },
    {
      id: 2,
      tgUsername: 'second_owner',
      name: null,
      status: 'APPROVED',
      isServiceOwner: true,
      projectCount: 0,
      projectLimit: 5,
      lastLoginAt: null,
    },
    {
      id: 3,
      tgUsername: 'anna_manager',
      name: null,
      status: 'APPROVED',
      isServiceOwner: false,
      projectCount: 1,
      projectLimit: 7,
      lastLoginAt: '2026-12-09T06:32:00.000Z',
    },
    {
      id: 6,
      tgUsername: 'stroy_market',
      name: null,
      status: 'BLOCKED',
      isServiceOwner: false,
      projectCount: 2,
      projectLimit: 5,
      lastLoginAt: '2026-11-12T15:20:00.000Z',
    },
  ],
}

const ONLY_ME: ServiceAccounts = { applications: [], accounts: FULL.accounts.slice(0, 1) }

function openInvites(server: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('service_owner')), ...server })
  renderApp('/invites')
  return fetchMock
}

function rowOf(text: string): HTMLElement {
  const row = screen
    .getAllByText(text)
    .map((element) => element.closest('tr'))
    .find((found) => found !== null)
  if (!row) throw new Error(`no row for ${text}`)
  return row
}

describe('InvitesPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should list applications and accounts', async () => {
    openInvites({ [LIST]: ok(FULL) })

    expect(await screen.findByText('kuhni-volga.example')).toBeInTheDocument()
    expect(screen.getByText('2 ждут решения')).toBeInTheDocument()
    expect(within(rowOf('@dveri_saratov')).getByText('ничего не написал')).toBeInTheDocument()
    expect(screen.getByText('4 аккаунта')).toBeInTheDocument()
    const me = rowOf('@viktor')
    expect(me).toHaveTextContent('— это вы')
    expect(me).toHaveTextContent('3 из 5')
    expect(within(me).queryByRole('button')).not.toBeInTheDocument()
    expect(within(rowOf('@second_owner')).queryByRole('button')).not.toBeInTheDocument()
    expect(rowOf('@second_owner')).toHaveTextContent('ещё не входил')
    expect(rowOf('@anna_manager')).toHaveTextContent('1 из 7')
    expect(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' })).toBeInTheDocument()
    expect(rowOf('@stroy_market')).toHaveTextContent('Заблокирован')
    expect(within(rowOf('@stroy_market')).getByRole('button', { name: 'Вернуть доступ' })).toBeInTheDocument()
  })

  it('should show empty states when only the service owner uses the service', async () => {
    openInvites({ [LIST]: ok(ONLY_ME) })

    expect(await screen.findByRole('heading', { name: 'Новых заявок нет' })).toBeInTheDocument()
    expect(screen.getByText('1 аккаунт')).toBeInTheDocument()
    expect(screen.getByText(/Пока сервисом пользуетесь только вы/)).toBeInTheDocument()
  })

  it('should approve an application and report that the bot told the person', async () => {
    const fetchMock = openInvites({
      [LIST]: [ok(FULL), ok({ ...FULL, applications: FULL.applications.slice(1) })],
      'POST /api/admin/service/accounts/4/approve': ok({ accountId: 4, status: 'APPROVED', notified: true }),
    })

    await screen.findByText('@olga_kuhni')
    fireEvent.click(within(rowOf('@olga_kuhni')).getByRole('button', { name: 'Допустить' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      '@olga_kuhni допущен к сервису. Служебный бот сообщил об этом.',
    )
    await waitFor(() => {
      expect(screen.queryByText('@olga_kuhni')).not.toBeInTheDocument()
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/service/accounts/4/approve', expect.objectContaining({ method: 'POST' }))
  })

  it('should ask before rejecting and do nothing on cancel', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/accounts/5/reject': ok({ accountId: 5, status: 'BLOCKED', notified: false }),
    })
    await screen.findByText('@dveri_saratov')

    fireEvent.click(within(rowOf('@dveri_saratov')).getByRole('button', { name: 'Отклонить' }))
    fireEvent.click(within(rowOf('@dveri_saratov')).getByRole('button', { name: 'Отмена' }))
    expect(fetchMock).not.toHaveBeenCalledWith('/api/admin/service/accounts/5/reject', expect.anything())

    fireEvent.click(within(rowOf('@dveri_saratov')).getByRole('button', { name: 'Отклонить' }))
    expect(within(rowOf('@dveri_saratov')).getByRole('group', { name: 'Отклонить заявку?' })).toBeInTheDocument()
    fireEvent.click(within(rowOf('@dveri_saratov')).getByRole('button', { name: 'Да, отклонить' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Заявка @dveri_saratov отклонена. Сообщить через служебного бота не получилось',
    )
  })

  it('should close access after confirmation', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/accounts/3/block': ok({ accountId: 3, status: 'BLOCKED', notified: true }),
    })
    await screen.findByText('@anna_manager')

    fireEvent.click(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' }))
    fireEvent.click(within(rowOf('@anna_manager')).getByRole('button', { name: 'Да, закрыть' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Доступ @anna_manager закрыт.')
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/service/accounts/3/block', expect.anything())
  })

  it('should return access without asking', async () => {
    openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/accounts/6/unblock': ok({ accountId: 6, status: 'APPROVED', notified: true }),
    })
    await screen.findByText('@stroy_market')

    fireEvent.click(within(rowOf('@stroy_market')).getByRole('button', { name: 'Вернуть доступ' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Доступ @stroy_market возвращён.')
  })

  it('should explain that another service owner decided first', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/accounts/4/approve': fail(409, 'ACCOUNT_STATE_CHANGED'),
    })
    await screen.findByText('@olga_kuhni')

    fireEvent.click(within(rowOf('@olga_kuhni')).getByRole('button', { name: 'Допустить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Состояние аккаунта уже изменилось')
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/admin/service/accounts')).toHaveLength(2)
    })
  })

  it('should invite by username and clear the field', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/invitations': ok({ result: 'invited', accountId: 9, notified: false }),
    })
    await screen.findByText('@olga_kuhni')
    const input = screen.getByRole('textbox', { name: 'Имя в Telegram' })

    fireEvent.change(input, { target: { value: '@New_Person' } })
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      '@New_Person приглашён. Он сможет войти сразу',
    )
    expect(input).toHaveValue('')
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/service/invitations') ?? []
    expect(init?.body).toBe(JSON.stringify({ username: '@New_Person' }))
  })

  it('should report an approved application when the invited person already applied', async () => {
    openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/invitations': ok({ result: 'approved', accountId: 4, notified: true }),
    })
    await screen.findByText('@olga_kuhni')

    fireEvent.change(screen.getByRole('textbox', { name: 'Имя в Telegram' }), { target: { value: 'olga_kuhni' } })
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      '@olga_kuhni уже оставлял заявку — доступ открыт. Служебный бот сообщил об этом.',
    )
  })

  it.each([
    ['INVALID_USERNAME', 'от 5 до 32 знаков'],
    ['ALREADY_HAS_ACCESS', 'У @someone уже есть доступ.'],
    ['ACCOUNT_BLOCKED', 'нажмите «Вернуть доступ»'],
    ['ALREADY_INVITED', '@someone уже приглашён'],
  ])('should explain the refusal %s and keep the name', async (code, text) => {
    openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/invitations': fail(code === 'INVALID_USERNAME' ? 400 : 409, code),
    })
    await screen.findByText('@olga_kuhni')
    const input = screen.getByRole('textbox', { name: 'Имя в Telegram' })

    fireEvent.change(input, { target: { value: 'someone' } })
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(input).toHaveValue('someone')
  })

  it('should offer to retry when the list does not load', async () => {
    openInvites({ [LIST]: [fail(503, 'SERVICE_UNAVAILABLE'), ok(FULL)] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис временно недоступен')
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }))

    expect(await screen.findByText('kuhni-volga.example')).toBeInTheDocument()
  })
})
