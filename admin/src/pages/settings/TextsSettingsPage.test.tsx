import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectText, ProjectTextsView } from '../../api/texts'
import { CALLBACK_TEXT_MAX_LENGTH } from '../../api/texts'
import { fail, fakeServer, meOf, ok, renderApp, type FakeAnswer } from '../../test/render-app'

const PATH = '/api/admin/projects/5/texts'
const WELCOME = 'Здравствуйте! Это поддержка «Мебель Дом».'

function text(key: string, group: string, extra: Partial<ProjectText> = {}): ProjectText {
  return { key, group, text: key, defaultText: key, changed: false, ...extra }
}

const VIEW: ProjectTextsView = {
  texts: [
    text('welcome', 'Приветствие', { text: WELCOME, defaultText: WELCOME }),
    text('deliveryFailed', 'Если что-то пошло не так', {
      text: 'Не отправилось',
      defaultText: 'Не дошло',
      changed: true,
    }),
    text('technicalError', 'Если что-то пошло не так', { text: 'Сбой', defaultText: 'Сбой' }),
    text('callbacks.thanksClosed', 'Ответы на кнопки', {
      text: 'Спасибо! Закрыли.',
      defaultText: 'Спасибо! Обращение закрыто.',
      changed: true,
    }),
    text('new.key', 'Прочее', { text: 'Новый текст', defaultText: 'Новый текст' }),
  ],
}

/** Все тексты вкладки по группам сервера — чтобы проверить много строк */
const MANY: ProjectTextsView = {
  texts: [
    ...['welcome'].map((key) => text(key, 'Приветствие')),
    ...[
      'onboarding.askPhoneNew',
      'onboarding.askPhoneExisting',
      'onboarding.askPhoneChange',
      'onboarding.phoneSaved',
      'onboarding.phoneSkipped',
      'onboarding.phoneConfirmed',
      'onboarding.phoneUpdated',
      'phone.requestWithPhone',
      'phone.requestWithoutPhone',
      'phone.sendContact',
      'phone.wrongContact',
      'phone.noTicket',
      'phone.alreadySaved',
      'phone.updated',
    ].map((key) => text(key, 'Просьба оставить телефон')),
    ...['onboarding.ticketCreated', 'ticketCreated', 'autoclose.client'].map((key) =>
      text(key, 'Обращение принято и закрыто'),
    ),
    ...[
      'deliveryFailed',
      'rateLimitError',
      'technicalError',
      'unsupportedMessageType',
      'ticketCreateError',
    ].map((key) => text(key, 'Если что-то пошло не так')),
    ...[
      'callbacks.thanksClosed',
      'callbacks.alreadyClosed',
      'callbacks.closeError',
      'callbacks.ticketNotFound',
      'callbacks.notYourTicket',
      'callbacks.phoneConfirmed',
      'callbacks.userNotFound',
      'callbacks.unknownCommand',
    ].map((key) => text(key, 'Ответы на кнопки')),
    ...[
      'webOnboarding.ticketCreated',
      'webOnboarding.askPhone',
      'webToTelegram.welcome',
      'webToTelegram.askPhone',
      'startLink.siteInvalid',
      'startLink.webChatInvalid',
    ].map((key) => text(key, 'Прочее')),
  ],
}

function openTexts(answers: Record<string, FakeAnswer | FakeAnswer[]>, project = '5') {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')), ...answers })
  renderApp(`/projects/${project}/settings/texts`)
  return fetchMock
}

function savedBody(fetchMock: ReturnType<typeof fakeServer>): unknown {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
  const body = call?.[1]?.body
  return typeof body === 'string' ? JSON.parse(body) : undefined
}

function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Сохранить' })
}

/** Открывает вкладку и держит запрос текстов без ответа — так видно состояние загрузки */
function holdTexts() {
  const fetchMock = fakeServer({ 'GET /api/admin/me': ok(meOf('owner')) })
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return url.endsWith('/texts') ? new Promise<Response>(() => undefined) : fetchMock(input, init)
    }),
  )
  renderApp('/projects/5/settings/texts')
}

/** Поле с его меткой, пометкой и ошибкой */
function fieldOf(field: HTMLElement): HTMLElement {
  const fieldBox = field.closest<HTMLElement>('.field')
  if (!fieldBox) {
    throw new Error('The field is not inside .field')
  }
  return fieldBox
}

describe('TextsSettingsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('should show the texts in groups with their marks and not save an unchanged form', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })

    expect(await screen.findByLabelText('В Telegram')).toHaveValue(WELCOME)
    expect(screen.getByLabelText('Сообщение не доставлено')).toHaveValue('Не отправилось')
    expect(screen.getByLabelText('Технический сбой')).toHaveValue('Сбой')
    expect(screen.getByLabelText('Обращение закрыто')).toHaveAccessibleDescription(
      'Посетитель нажал «Закрыть обращение» — и обращение закрылось.',
    )
    expect(screen.getAllByText('по умолчанию')).toHaveLength(3)
    expect(screen.getAllByText('изменён')).toHaveLength(2)
    expect(screen.getAllByText('1 текст изменён')).toHaveLength(2)
    expect(screen.getAllByText('Вернуть как было')).toHaveLength(2)
    expect(saveButton()).toBeDisabled()
  })

  it('should name a text without a label by its key', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })

    expect(await screen.findByLabelText('new.key')).toHaveValue('Новый текст')
  })

  it('should list the placeholders and send the site welcome to the widget tab', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    await screen.findByLabelText('В Telegram')

    const list = screen.getByRole('list', { name: 'Подстановки' })
    for (const name of ['{name}', '{site}', '{phone}', '{days}', '{service}', '{help}']) {
      expect(within(list).getByText(name)).toBeInTheDocument()
    }
    expect(within(list).getByText('Имя посетителя')).toBeInTheDocument()
    expect(within(list).getByText('Куда писать о неполадках сервиса')).toBeInTheDocument()
    expect(screen.getByText(/Две последние подстановки задаёт владелец сервиса/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /сервис/i })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '«Виджет»' })).toHaveAttribute(
      'href',
      '/projects/5/settings/widget',
    )
  })

  it('should say that the answers to buttons are changed here and keep the other texts out', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    await screen.findByLabelText('В Telegram')

    expect(screen.getByText(/Ответы на кнопки для посетителя меняются здесь/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '«Сроки»' })).toHaveAttribute(
      'href',
      '/projects/5/settings/timing',
    )
    expect(
      screen.getByText('Это всплывающие подсказки Telegram — каждая не длиннее 200 знаков.'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Обращение закрыто')).toHaveAttribute(
      'maxlength',
      String(CALLBACK_TEXT_MAX_LENGTH),
    )
  })

  it('should mark an edited text as changed, send only it and report the save', async () => {
    const saved: ProjectTextsView = {
      texts: VIEW.texts.map((item) =>
        item.key === 'welcome' ? { ...item, text: 'Здравствуйте! Это «Мебель Дом».', changed: true } : item,
      ),
    }
    const fetchMock = openTexts({ [`GET ${PATH}`]: ok(VIEW), [`PUT ${PATH}`]: ok(saved) })

    fireEvent.change(await screen.findByLabelText('В Telegram'), {
      target: { value: '  Здравствуйте! Это «Мебель Дом».  ' },
    })

    expect(screen.getAllByText('изменён')).toHaveLength(3)
    expect(screen.getAllByText('1 текст изменён')).toHaveLength(3)
    expect(saveButton()).toBeEnabled()

    fireEvent.click(saveButton())

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(savedBody(fetchMock)).toEqual({ texts: { welcome: 'Здравствуйте! Это «Мебель Дом».' } })
    expect(screen.getByText(/Изменены 3 текста\./)).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('should return the text as it was and send an empty string for it', async () => {
    const saved: ProjectTextsView = {
      texts: VIEW.texts.map((item) => (item.key === 'deliveryFailed' ? { ...item, changed: false } : item)),
    }
    const fetchMock = openTexts({ [`GET ${PATH}`]: ok(VIEW), [`PUT ${PATH}`]: ok(saved) })
    const field = await screen.findByLabelText('Сообщение не доставлено')

    fireEvent.click(within(fieldOf(field)).getByRole('button', { name: 'Вернуть как было' }))

    expect(field).toHaveValue('Не дошло')
    expect(within(fieldOf(field)).getByText('по умолчанию')).toBeInTheDocument()
    expect(within(fieldOf(field)).queryByRole('button', { name: 'Вернуть как было' })).not.toBeInTheDocument()

    fireEvent.click(saveButton())

    expect(await screen.findByRole('heading', { name: 'Сохранено' })).toBeInTheDocument()
    expect(savedBody(fetchMock)).toEqual({ texts: { deliveryFailed: '' } })
    expect(screen.getByText(/Изменён 1 текст\./)).toBeInTheDocument()
  })

  it('should put the default text back when a field is cleared and left', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    const field = await screen.findByLabelText('Сообщение не доставлено')

    fireEvent.change(field, { target: { value: '' } })

    expect(within(fieldOf(field)).getByText('по умолчанию')).toBeInTheDocument()

    fireEvent.blur(field)

    expect(field).toHaveValue('Не дошло')
    expect(saveButton()).toBeEnabled()
  })

  it('should explain an unknown placeholder and not let it be saved', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    const field = await screen.findByLabelText('В Telegram')

    fireEvent.change(field, { target: { value: 'Здравствуйте, {imya}!' } })

    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(/В тексте есть подстановка \{imya\}/)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'В тексте есть подстановка {imya} — такой мы не знаем.',
    )
    expect(saveButton()).toBeDisabled()
    expect(
      screen.getByText('Сохранить нельзя, пока в группе «Приветствие» не исправлен текст «В Telegram».'),
    ).toBeInTheDocument()

    fireEvent.change(field, { target: { value: 'Здравствуйте, {name}!' } })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(saveButton()).toBeEnabled()
  })

  it.each([
    ['В Telegram', 'Здравствуйте, {name', 'В тексте не закрыта фигурная скобка — «{name».'],
    ['В Telegram', '{name} {phone}', 'Текст состоит из одних подстановок в фигурных скобках.'],
    ['Обращение закрыто', 'а'.repeat(CALLBACK_TEXT_MAX_LENGTH + 1), 'Ответ на кнопку — не длиннее 200 знаков.'],
  ])('should explain the problem in the text «%s» and not let it be saved', async (label, value, line) => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    const field = await screen.findByLabelText(label)

    fireEvent.change(field, { target: { value } })

    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(line)).toBeInTheDocument()
    expect(screen.getByText('Что сделать:', { exact: false })).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('should not check a text that was not edited', async () => {
    const broken: ProjectTextsView = {
      texts: [text('deliveryFailed', 'Если что-то пошло не так', { text: '{imya}', defaultText: '{imya}' })],
    }
    openTexts({ [`GET ${PATH}`]: ok(broken) })
    const field = await screen.findByLabelText('Сообщение не доставлено')

    expect(field).toHaveValue('{imya}')
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(saveButton()).toBeDisabled()
  })

  it('should not show the welcome of the site chat', async () => {
    openTexts({ [`GET ${PATH}`]: ok({ texts: [text('webOnboarding.welcome', 'Приветствие'), ...VIEW.texts] }) })
    await screen.findByLabelText('В Telegram')

    expect(screen.queryByLabelText('На сайте')).not.toBeInTheDocument()
    expect(screen.getAllByRole('textbox')).toHaveLength(5)
  })

  it('should return the saved texts on cancel', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW) })
    const field = await screen.findByLabelText('Сообщение не доставлено')

    fireEvent.change(field, { target: { value: 'Другое' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))

    expect(field).toHaveValue('Не отправилось')
    expect(screen.getByRole('button', { name: 'Отменить' })).toBeDisabled()
    expect(saveButton()).toBeDisabled()
  })

  it('should show the save error and keep the draft', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW), [`PUT ${PATH}`]: fail(500, 'INTERNAL_ERROR') })

    fireEvent.change(await screen.findByLabelText('В Telegram'), { target: { value: 'Новый привет' } })
    fireEvent.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось сохранить.')
    expect(screen.getByLabelText('В Telegram')).toHaveValue('Новый привет')
  })

  it('should tell when the server refuses the texts', async () => {
    openTexts({ [`GET ${PATH}`]: ok(VIEW), [`PUT ${PATH}`]: fail(400, 'BROKEN_PROJECT_TEXTS') })

    fireEvent.change(await screen.findByLabelText('В Telegram'), { target: { value: 'Новый привет' } })
    fireEvent.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('Сервер не принял тексты')
  })

  it('should say the project is not found for a project of another account', async () => {
    openTexts({ 'GET /api/admin/projects/7/texts': fail(404, 'PROJECT_NOT_FOUND') }, '7')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Проект не найден: его нет или он принадлежит другому аккаунту.',
    )
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
  })

  it('should show loading while the texts are on their way', async () => {
    holdTexts()

    expect(await screen.findByText('Загружаем тексты…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
  })

  it('should offer a retry when loading fails', async () => {
    openTexts({ [`GET ${PATH}`]: [fail(503, 'UNAVAILABLE'), ok(VIEW)] })

    expect(await screen.findByText(/Не удалось загрузить тексты/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByLabelText('В Telegram')).toHaveValue(WELCOME)
  })

  it('should say there are no texts when the server returns none', async () => {
    openTexts({ [`GET ${PATH}`]: ok({ texts: [] }) })

    expect(await screen.findByText('Здесь пока нет текстов.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
  })

  it('should open the first group only when there are many texts', async () => {
    openTexts({ [`GET ${PATH}`]: ok(MANY) })

    expect(await screen.findByLabelText('В Telegram')).toBeInTheDocument()
    const groups = [...document.querySelectorAll('details')]
    expect(groups).toHaveLength(6)
    expect(groups[0]).toHaveAttribute('open')
    expect(groups.slice(1).every((group) => !group.hasAttribute('open'))).toBe(true)
    expect(document.querySelectorAll('textarea')).toHaveLength(MANY.texts.length)
    expect(screen.getByLabelText('Обращение создано в Telegram')).toBeInTheDocument()
    expect(screen.getByLabelText('Новый номер записан')).toBeInTheDocument()
  })
})
