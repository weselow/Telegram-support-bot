import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TicketConversation, TicketMessage } from '../../api/tickets'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/tickets/u-1'
const RESEND = 'POST /api/admin/projects/5/messages/m-3/resend'

function message(overrides: Partial<TicketMessage> = {}): TicketMessage {
  return {
    id: 'm-1',
    direction: 'USER_TO_SUPPORT',
    channel: 'WEB',
    text: 'Здравствуйте, когда привезут заказ?',
    mediaType: null,
    mediaUrl: null,
    mediaDuration: null,
    delivery: 'delivered',
    deliveryError: null,
    deliveryStartedAt: null,
    isInternal: false,
    authorName: null,
    createdAt: '2026-11-29T15:20:00.000Z',
    ...overrides,
  }
}

function conversation(messages: TicketMessage[], extra: Partial<TicketConversation['ticket']> = {}): TicketConversation {
  return {
    ticket: {
      id: 'u-1',
      name: 'Анна',
      phone: '+7 917 000-00-42',
      tgUserId: null,
      tgUsername: null,
      sourceUrl: 'https://mebel-dom.example/order/status',
      status: 'IN_PROGRESS',
      firstMessage: null,
      messageCount: messages.length,
      delivery: 'delivered',
      createdAt: '2026-11-29T15:20:00.000Z',
      hasTopic: true,
      ...extra,
    },
    messages,
    truncated: false,
  }
}

function openTicket(answers: Record<string, FakeAnswer | FakeAnswer[]>) {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  const app = renderApp('/projects/5/tickets/u-1')
  return { fetchMock, ...app }
}

describe('TicketPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show how long a delivery has been pending', async () => {
    openTicket({
      [`GET ${PATH}`]: ok(
        conversation([
          message({
            id: 'm-1',
            direction: 'SUPPORT_TO_USER',
            delivery: 'pending',
            deliveryStartedAt: new Date(Date.now() - 12 * 60000 - 5000).toISOString(),
          }),
          message({ id: 'm-2', direction: 'SUPPORT_TO_USER', delivery: 'pending' }),
        ]),
      ),
    })

    expect(await screen.findByText('отправляется уже 12 мин')).toBeInTheDocument()
    expect(screen.getByText('отправляется')).toBeInTheDocument()
  })

  it('should show the conversation with delivery marks, staff replies, attachments and notes apart', async () => {
    openTicket({
      [`GET ${PATH}`]: ok(
        conversation([
          message(),
          message({ id: 'm-2', mediaType: 'IMAGE', mediaUrl: '/api/admin/projects/5/media/f1', text: '' }),
          message({ id: 'm-3', direction: 'SUPPORT_TO_USER', authorName: 'Ольга', text: 'Привезём в 16:00' }),
          message({ id: 'm-4', isInternal: true, direction: 'SUPPORT_TO_USER', authorName: 'Ольга', text: '// склад: после 16:00' }),
          message({ id: 'm-5', mediaType: 'VOICE', mediaUrl: '/api/admin/projects/5/media/f2', mediaDuration: 14, text: '' }),
        ]),
      ),
    })

    await screen.findByText('Всё доставлено в группу')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Анна · +7 917 000-00-42')
    expect(screen.getByText('В работе')).toBeInTheDocument()
    expect(screen.getByText('Всё доставлено в группу')).toBeInTheDocument()
    expect(screen.getByText('Здравствуйте, когда привезут заказ?')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Вложение: картинка' })).toHaveAttribute('src', '/api/admin/projects/5/media/f1')
    expect(screen.getByText('Ольга · сотрудник')).toBeInTheDocument()
    expect(screen.getByText('Ольга · заметка для своих — посетитель не видел')).toBeInTheDocument()
    expect(screen.getByText('осталась только в группе')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Голосовое сообщение, 0:14' })).toHaveAttribute('href', '/api/admin/projects/5/media/f2')
    expect(screen.getByText('4 и 1 в заметках для своих')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '← Все обращения' })).toHaveAttribute('href', '/projects/5/tickets')
  })

  it('should show loading while the conversation is on its way', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
    const answerMe = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((input, init) =>
      input === PATH ? new Promise<Response>(() => undefined) : (answerMe?.(input, init) ?? Promise.reject(new Error('no fetch'))),
    )
    renderApp('/projects/5/tickets/u-1')

    expect(await screen.findByText('Загружаем переписку…')).toHaveAttribute('role', 'status')
  })

  it('should say the ticket is not found for a ticket of another project', async () => {
    openTicket({ [`GET ${PATH}`]: fail(404, 'TICKET_NOT_FOUND') })

    expect(await screen.findByRole('alert')).toHaveTextContent('Обращение не найдено')
  })

  it('should say the project is not found for a project of another account', async () => {
    openTicket({ [`GET ${PATH}`]: fail(404, 'PROJECT_NOT_FOUND') })

    expect(await screen.findByRole('alert')).toHaveTextContent('Проект не найден')
  })

  it('should show an error with a retry that loads again', async () => {
    openTicket({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(conversation([message()]))] })

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить переписку.')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByText('Здравствуйте, когда привезут заказ?')).toBeInTheDocument()
  })

  it('should explain an undelivered message and resend it', async () => {
    const failed = message({ id: 'm-3', delivery: 'failed', deliveryError: 'TOPIC: no_topic' })
    const { fetchMock } = openTicket({
      [`GET ${PATH}`]: ok(conversation([message(), failed])),
      [RESEND]: ok({ status: 'delivered', message: message({ id: 'm-3' }) }),
    })

    expect(await screen.findByText('1 сообщение не доставлено')).toBeInTheDocument()
    const notice = screen.getByRole('alert')
    expect(within(notice).getByText('Причина: В группу: у обращения нет темы в группе')).toBeInTheDocument()
    fireEvent.click(within(notice).getByRole('button', { name: 'Отправить в группу снова' }))

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Всё доставлено в группу')).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${typeof input === 'string' ? input : ''}`)).toContain(RESEND)
  })

  it('should keep the notice with the new reason when the resend failed again', async () => {
    openTicket({
      [`GET ${PATH}`]: ok(conversation([message({ id: 'm-3', delivery: 'failed', deliveryError: 'TOPIC: a' })])),
      [RESEND]: ok({ status: 'failed', message: message({ id: 'm-3', delivery: 'failed', deliveryError: 'TOPIC: Forbidden: bot was kicked' }) }),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Отправить в группу снова' }))

    expect(await screen.findByText('Причина: В группу: Forbidden: bot was kicked')).toBeInTheDocument()
  })

  it('should tell when the message is no longer undelivered', async () => {
    openTicket({
      [`GET ${PATH}`]: ok(conversation([message({ id: 'm-3', delivery: 'failed' })])),
      [RESEND]: fail(409, 'MESSAGE_NOT_FAILED'),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Отправить в группу снова' }))

    expect(await screen.findByText(/Сообщение уже не числится недоставленным/)).toBeInTheDocument()
  })

  it('should offer to send an undelivered staff reply to the visitor', async () => {
    openTicket({
      [`GET ${PATH}`]: ok(
        conversation([message({ id: 'm-3', direction: 'SUPPORT_TO_USER', delivery: 'failed', authorName: 'Ольга' })]),
      ),
    })

    expect(await screen.findByRole('button', { name: 'Отправить посетителю снова' })).toBeInTheDocument()
    expect(screen.getByText('Этот ответ не дошёл до посетителя')).toBeInTheDocument()
  })
})
