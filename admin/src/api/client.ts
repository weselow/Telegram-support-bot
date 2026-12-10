/**
 * Единственный модуль запросов к серверу. Ответ сервера всегда
 * { success: true, data } или { success: false, error: { code, message } };
 * здесь он разбирается, а ошибка становится исключением ApiError.
 * Ответ 401 — сессии нет: зовётся обработчик, который ставит экран входа.
 */

export class ApiError extends Error {
  /** HTTP-код ответа; 0 — ответа нет (сеть, сервер не отвечает) */
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

interface ErrorBody {
  success: false
  error: { code: string; message: string }
}

interface SuccessBody<T> {
  success: true
  data: T
}

type UnauthorizedHandler = () => void

let onUnauthorized: UnauthorizedHandler | null = null

/** Что делать при ответе 401; null — снять обработчик */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler
}

function isErrorBody(body: unknown): body is ErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) {
    return false
  }
  const error: unknown = body.error
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error
}

function isSuccessBody<T>(body: unknown): body is SuccessBody<T> {
  return typeof body === 'object' && body !== null && 'success' in body && body.success === true
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  }
  if (options.body !== undefined) {
    init.headers = { accept: 'application/json', 'content-type': 'application/json' }
    init.body = JSON.stringify(options.body)
  }
  if (options.signal) {
    init.signal = options.signal
  }
  try {
    return await fetch(path, init)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }
    throw new ApiError(0, 'NETWORK_ERROR', 'No response from server')
  }
}

/** Запрос к API; возвращает data из ответа или бросает ApiError */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(path, options)
  const body = await readBody(response)
  if (response.status === 401) {
    onUnauthorized?.()
  }
  if (!response.ok || !isSuccessBody<T>(body)) {
    if (isErrorBody(body)) {
      throw new ApiError(response.status, body.error.code, body.error.message)
    }
    throw new ApiError(response.status, 'BAD_RESPONSE', `Unexpected response ${String(response.status)}`)
  }
  return body.data
}

/** Понятный человеку текст ошибки запроса */
export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Что-то пошло не так. Обновите страницу и попробуйте ещё раз.'
  }
  switch (error.status) {
    case 0:
      return 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.'
    case 401:
      return 'Сессия закончилась. Войдите ещё раз.'
    case 403:
      return 'Для этого действия не хватает прав.'
    case 429:
      return 'Слишком много попыток подряд. Подождите минуту и попробуйте снова.'
    case 503:
      return 'Сервис временно недоступен. Попробуйте через минуту.'
    default:
      return `Сервер ответил ошибкой (код ${String(error.status)}). Попробуйте ещё раз.`
  }
}
