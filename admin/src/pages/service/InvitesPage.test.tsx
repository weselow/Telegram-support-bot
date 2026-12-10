import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
      customProjectLimit: null,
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
      customProjectLimit: null,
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
      customProjectLimit: 7,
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
      customProjectLimit: null,
      lastLoginAt: '2026-11-12T15:20:00.000Z',
    },
  ],
  defaultProjectLimit: 5,
}

const ONLY_ME: ServiceAccounts = { ...FULL, applications: [], accounts: FULL.accounts.slice(0, 1) }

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

function limitField(person: string): HTMLElement {
  return within(rowOf(person)).getByRole('textbox', { name: `Предел проектов ${person}` })
}

function setLimit(person: string, value: string) {
  fireEvent.change(limitField(person), { target: { value } })
  fireEvent.click(within(rowOf(person)).getByRole('button', { name: `Сохранить предел проектов ${person}` }))
}

describe('InvitesPage', () => {
  const scrollIntoView = vi.fn()

  beforeEach(() => {
    scrollIntoView.mockClear()
    Element.prototype.scrollIntoView = scrollIntoView
  })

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
    expect(me).toHaveTextContent('3 из')
    expect(limitField('@viktor')).toHaveValue('')
    expect(limitField('@viktor')).toHaveAttribute('placeholder', '5')
    expect(within(me).queryByRole('button', { name: /доступ/ })).not.toBeInTheDocument()
    expect(within(rowOf('@second_owner')).queryByRole('button', { name: /доступ/ })).not.toBeInTheDocument()
    expect(rowOf('@second_owner')).toHaveTextContent('ещё не входил')
    expect(limitField('@anna_manager')).toHaveValue('7')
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

  it('should move the keyboard focus to the confirmation and back on Escape or cancel', async () => {
    openInvites({ [LIST]: ok(FULL) })
    await screen.findByText('@anna_manager')

    fireEvent.click(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' }))
    expect(within(rowOf('@anna_manager')).getByRole('button', { name: 'Да, закрыть' })).toHaveFocus()

    fireEvent.keyDown(within(rowOf('@anna_manager')).getByRole('button', { name: 'Да, закрыть' }), {
      key: 'Escape',
    })
    expect(within(rowOf('@anna_manager')).queryByRole('group')).not.toBeInTheDocument()
    expect(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' })).toHaveFocus()

    fireEvent.click(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' }))
    fireEvent.click(within(rowOf('@anna_manager')).getByRole('button', { name: 'Отмена' }))
    expect(within(rowOf('@anna_manager')).getByRole('button', { name: 'Закрыть доступ' })).toHaveFocus()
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
      'POST /api/admin/service/invitations': ok({ accountId: 9 }),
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

  it.each([
    ['@Olga_Kuhni', '@Olga_Kuhni уже есть среди заявок — решите там, строка подсвечена.', '@olga_kuhni'],
    ['anna_manager', '@anna_manager уже есть среди аккаунтов — решите там, строка подсвечена.', '@anna_manager'],
  ])('should send the owner to the existing row of %s instead of inviting', async (name, text, row) => {
    openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/invitations': fail(409, 'USERNAME_HAS_ACCOUNT'),
    })
    await screen.findByText('@olga_kuhni')

    fireEvent.change(screen.getByRole('textbox', { name: 'Имя в Telegram' }), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(rowOf(row)).toHaveClass('highlight')
    expect(document.querySelectorAll('tr.highlight')).toHaveLength(1)
    expect(scrollIntoView).toHaveBeenCalled()
  })

  it('should explain a person who signed in but has not applied yet', async () => {
    openInvites({
      [LIST]: ok(FULL),
      'POST /api/admin/service/invitations': fail(409, 'USERNAME_HAS_ACCOUNT'),
    })
    await screen.findByText('@olga_kuhni')

    fireEvent.change(screen.getByRole('textbox', { name: 'Имя в Telegram' }), { target: { value: 'quiet_one' } })
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '@quiet_one уже входил в кабинет, но заявку пока не оставил.',
    )
    expect(document.querySelector('tr.highlight')).toBeNull()
  })

  it.each([
    ['INVALID_USERNAME', 'от 5 до 32 знаков'],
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

  it('should offer saving the project limit only after it changes', async () => {
    openInvites({ [LIST]: ok(FULL) })
    await screen.findByText('@anna_manager')

    expect(within(rowOf('@anna_manager')).queryByRole('button', { name: 'Сохранить предел проектов @anna_manager' })).not.toBeInTheDocument()
    fireEvent.change(limitField('@anna_manager'), { target: { value: '8' } })
    expect(within(rowOf('@anna_manager')).getByRole('button', { name: 'Сохранить предел проектов @anna_manager' })).toBeInTheDocument()
    fireEvent.change(limitField('@anna_manager'), { target: { value: '7' } })
    expect(within(rowOf('@anna_manager')).queryByRole('button', { name: 'Сохранить предел проектов @anna_manager' })).not.toBeInTheDocument()
  })

  it('should save an own project limit and reload the list', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'PATCH /api/admin/service/accounts/3': ok({ accountId: 3, projectLimit: 12, customProjectLimit: 12 }),
    })
    await screen.findByText('@anna_manager')

    setLimit('@anna_manager', '12')

    expect(await screen.findByRole('status')).toHaveTextContent('@anna_manager может завести до 12 проектов.')
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/service/accounts/3') ?? []
    expect(init?.method).toBe('PATCH')
    expect(init?.body).toBe(JSON.stringify({ projectLimit: 12 }))
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/admin/service/accounts')).toHaveLength(2)
    })
  })

  it('should return to the common limit when the field is cleared', async () => {
    const fetchMock = openInvites({
      [LIST]: ok(FULL),
      'PATCH /api/admin/service/accounts/3': ok({ accountId: 3, projectLimit: 5, customProjectLimit: null }),
    })
    await screen.findByText('@anna_manager')

    setLimit('@anna_manager', '')

    expect(await screen.findByRole('status')).toHaveTextContent('@anna_manager: снова общий предел — 5 проектов.')
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/service/accounts/3') ?? []
    expect(init?.body).toBe(JSON.stringify({ projectLimit: null }))
  })

  it('should say that projects over the new limit stay', async () => {
    openInvites({
      [LIST]: ok(FULL),
      'PATCH /api/admin/service/accounts/6': ok({ accountId: 6, projectLimit: 1, customProjectLimit: 1 }),
    })
    await screen.findByText('@stroy_market')

    setLimit('@stroy_market', '1')

    expect(await screen.findByRole('status')).toHaveTextContent(
      '@stroy_market может завести до 1 проекта. Уже созданные проекты остаются',
    )
  })

  it.each(['150', '-1', '2.5', '0x10', '1e1', '5.0', '1 0'])('should not send the limit %s', async (value) => {
    const fetchMock = openInvites({ [LIST]: ok(FULL) })
    await screen.findByText('@anna_manager')

    setLimit('@anna_manager', value)

    expect(await screen.findByRole('alert')).toHaveTextContent('Предел проектов — целое число от 0 до 100')
    expect(fetchMock).not.toHaveBeenCalledWith('/api/admin/service/accounts/3', expect.anything())
  })

  it('should not offer saving the same number written another way', async () => {
    openInvites({ [LIST]: ok(FULL) })
    await screen.findByText('@anna_manager')

    fireEvent.change(limitField('@anna_manager'), { target: { value: '07' } })

    expect(
      within(rowOf('@anna_manager')).queryByRole('button', { name: 'Сохранить предел проектов @anna_manager' }),
    ).not.toBeInTheDocument()
  })

  it('should keep the focus in the field after saving with Enter', async () => {
    const saved: ServiceAccounts = {
      ...FULL,
      accounts: FULL.accounts.map((account) =>
        account.id === 3 ? { ...account, projectLimit: 12, customProjectLimit: 12 } : account,
      ),
    }
    const fetchMock = openInvites({
      [LIST]: [ok(FULL), ok(saved)],
      'PATCH /api/admin/service/accounts/3': ok({ accountId: 3, projectLimit: 12, customProjectLimit: 12 }),
    })
    await screen.findByText('@anna_manager')
    const field = limitField('@anna_manager')
    field.focus()

    fireEvent.change(field, { target: { value: '12' } })
    fireEvent.submit(field)

    await screen.findByRole('status')
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/admin/service/accounts')).toHaveLength(2)
    })
    await waitFor(() => {
      expect(limitField('@anna_manager')).not.toHaveAttribute('readonly')
    })
    expect(limitField('@anna_manager')).toBe(field)
    expect(field).toHaveFocus()
    expect(field).toHaveValue('12')
  })

  it('should tell an own limit of 0 from the common limit', async () => {
    const zero: ServiceAccounts = {
      ...FULL,
      accounts: FULL.accounts.map((account) =>
        account.id === 6 ? { ...account, projectLimit: 0, customProjectLimit: 0 } : account,
      ),
    }
    const fetchMock = openInvites({
      [LIST]: ok(zero),
      'PATCH /api/admin/service/accounts/3': ok({ accountId: 3, projectLimit: 0, customProjectLimit: 0 }),
    })
    await screen.findByText('@stroy_market')

    expect(limitField('@stroy_market')).toHaveValue('0')
    setLimit('@anna_manager', '0')

    await screen.findByRole('status')
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/service/accounts/3') ?? []
    expect(init?.body).toBe(JSON.stringify({ projectLimit: 0 }))
  })

  it('should mark the field with a wrong limit and say what is expected', async () => {
    openInvites({ [LIST]: ok(FULL) })
    await screen.findByText('@anna_manager')

    expect(limitField('@anna_manager')).not.toHaveAttribute('aria-invalid', 'true')
    setLimit('@anna_manager', '1e1')

    await screen.findByRole('alert')
    expect(limitField('@anna_manager')).toHaveAttribute('aria-invalid', 'true')
    expect(limitField('@anna_manager')).toHaveAccessibleDescription('Целое число от 0 до 100')
    fireEvent.change(limitField('@anna_manager'), { target: { value: '10' } })
    expect(limitField('@anna_manager')).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('should explain a limit the server refused', async () => {
    openInvites({
      [LIST]: ok(FULL),
      'PATCH /api/admin/service/accounts/3': fail(400, 'INVALID_PROJECT_LIMIT'),
    })
    await screen.findByText('@anna_manager')

    setLimit('@anna_manager', '9')

    expect(await screen.findByRole('alert')).toHaveTextContent('Предел проектов — целое число от 0 до 100')
  })

  it('should offer to retry when the list does not load', async () => {
    openInvites({ [LIST]: [fail(503, 'SERVICE_UNAVAILABLE'), ok(FULL)] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис временно недоступен')
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }))

    expect(await screen.findByText('kuhni-volga.example')).toBeInTheDocument()
  })
})
