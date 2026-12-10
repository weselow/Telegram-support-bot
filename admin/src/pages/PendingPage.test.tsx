import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fail, fakeServer, meOf, ok, renderApp } from '../test/render-app'

const APPLY = 'POST /api/admin/application'

function pendingMe(requestSite: string | null, requestNote: string | null = null) {
  const me = meOf('owner', 'PENDING')
  return ok({ ...me, account: { ...me.account, requestSite, requestNote } })
}

function fillAndSend(site: string, note = '') {
  fireEvent.change(screen.getByLabelText('Адрес вашего сайта'), { target: { value: site } })
  fireEvent.change(screen.getByLabelText(/Пара слов о себе/), { target: { value: note } })
  fireEvent.click(screen.getByRole('button', { name: 'Оставить заявку' }))
}

describe('PendingPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should send an application and show that it was sent', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': pendingMe(null),
      [APPLY]: ok({ requestSite: 'mebel-dom.example', requestNote: 'Мебель' }),
    })
    renderApp('/projects')
    expect(
      await screen.findByRole('heading', { name: 'Сервис пока открыт по приглашениям' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Вы вошли как Виктор Сергеев, но приглашения/)).toBeInTheDocument()

    fillAndSend(' mebel-dom.example ', 'Мебель')

    expect(await screen.findByRole('heading', { name: 'Заявка отправлена' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Сайт: mebel-dom.example.')
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/application') ?? []
    expect(init?.body).toBe(JSON.stringify({ site: ' mebel-dom.example ', note: 'Мебель' }))
  })

  it('should show the sent application after a new sign-in and let it be changed', async () => {
    const fetchMock = fakeServer({
      'GET /api/admin/me': pendingMe('mebel-dom.example', 'Мебель на заказ'),
      [APPLY]: ok({ requestSite: 'mebel-dom.example', requestNote: 'Мебель и кухни' }),
    })
    renderApp('/projects')

    expect(await screen.findByRole('heading', { name: 'Заявка отправлена' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Изменить заявку' }))

    expect(screen.getByLabelText('Адрес вашего сайта')).toHaveValue('mebel-dom.example')
    expect(screen.getByLabelText(/Пара слов о себе/)).toHaveValue('Мебель на заказ')
    fireEvent.change(screen.getByLabelText(/Пара слов о себе/), { target: { value: 'Мебель и кухни' } })
    fireEvent.click(screen.getByRole('button', { name: 'Оставить заявку' }))

    expect(await screen.findByRole('heading', { name: 'Заявка отправлена' })).toBeInTheDocument()
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/admin/application') ?? []
    expect(init?.body).toBe(JSON.stringify({ site: 'mebel-dom.example', note: 'Мебель и кухни' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить заявку' }))
    expect(screen.getByLabelText(/Пара слов о себе/)).toHaveValue('Мебель и кухни')
  })

  it('should not send a site shorter than 3 characters', async () => {
    const fetchMock = fakeServer({ 'GET /api/admin/me': pendingMe(null) })
    renderApp('/projects')
    await screen.findByRole('button', { name: 'Оставить заявку' })

    fillAndSend('  a ')

    expect(screen.getByRole('alert')).toHaveTextContent('Укажите адрес сайта')
    expect(fetchMock).not.toHaveBeenCalledWith('/api/admin/application', expect.anything())
  })

  it.each([
    [fail(400, 'INVALID_SITE'), 'Проверьте адрес сайта'],
    [fail(409, 'ACCOUNT_NOT_PENDING'), 'решение по вашему аккаунту уже принято'],
    [fail(503, 'SERVICE_UNAVAILABLE'), 'Сервис временно недоступен'],
  ])('should explain a refusal in plain words (%o)', async (answer, text) => {
    fakeServer({ 'GET /api/admin/me': pendingMe(null), [APPLY]: answer })
    renderApp('/projects')
    await screen.findByRole('button', { name: 'Оставить заявку' })

    fillAndSend('mebel-dom.example')

    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Оставить заявку' })).toBeEnabled()
  })
})
