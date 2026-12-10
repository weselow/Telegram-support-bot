import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiRequest, describeError, setUnauthorizedHandler } from './client'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('client', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchMock.mockReset()
    setUnauthorizedHandler(null)
  })

  describe('apiRequest', () => {
    it('should return data from a successful answer', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data: { id: 7 } }))

      const data = await apiRequest<{ id: number }>('/api/admin/me')

      expect(data).toEqual({ id: 7 })
    })

    it('should send cookies of the same site only and JSON body', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { success: true, data: null }))

      await apiRequest('/api/admin/auth/login', { method: 'POST', body: { a: 1 } })

      const init = fetchMock.mock.calls[0]?.[1]
      expect(init?.credentials).toBe('same-origin')
      expect(init?.method).toBe('POST')
      expect(init?.body).toBe('{"a":1}')
      expect(init?.headers).toEqual({ accept: 'application/json', 'content-type': 'application/json' })
    })

    it('should throw ApiError with code and message from the error answer', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(429, { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } }),
      )

      const error = await apiRequest('/x').catch((e: unknown) => e)

      expect(error).toBeInstanceOf(ApiError)
      expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', message: 'Too many' })
    })

    it('should throw BAD_RESPONSE when the answer is not JSON', async () => {
      fetchMock.mockResolvedValue(new Response('<html>', { status: 502 }))

      await expect(apiRequest('/x')).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' })
    })

    it('should throw NETWORK_ERROR with status 0 when fetch fails', async () => {
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

      await expect(apiRequest('/x')).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' })
    })

    it('should pass an abort through unchanged', async () => {
      fetchMock.mockRejectedValue(new DOMException('aborted', 'AbortError'))

      await expect(apiRequest('/x')).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('should call the unauthorized handler on 401', async () => {
      const handler = vi.fn()
      setUnauthorizedHandler(handler)
      fetchMock.mockResolvedValue(
        jsonResponse(401, { success: false, error: { code: 'UNAUTHORIZED', message: 'Sign in' } }),
      )

      await expect(apiRequest('/x')).rejects.toMatchObject({ status: 401 })
      expect(handler).toHaveBeenCalledTimes(1)
    })
  })

  describe('describeError', () => {
    it.each([
      [0, 'Нет связи с сервером'],
      [401, 'Войдите ещё раз'],
      [403, 'не хватает прав'],
      [429, 'Подождите минуту'],
      [503, 'временно недоступен'],
      [500, 'код 500'],
    ])('should explain status %i in plain words', (status, text) => {
      expect(describeError(new ApiError(status, 'X', 'x'))).toContain(text)
    })

    it('should explain an unknown error', () => {
      expect(describeError(new Error('boom'))).toContain('Что-то пошло не так')
    })
  })
})
