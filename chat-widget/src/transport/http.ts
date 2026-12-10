/**
 * HTTP client for chat API
 */

import type {
  InitResponse,
  HistoryResponse,
  TelegramLinkResponse,
  BotInfoResponse,
  FileUploadResponse
} from '../types/messages'
import { errorLogger } from '../utils/error-logger'
import { withWidgetKey } from '../utils/widget-key'
import { isServerWidgetSettings, type ServerWidgetSettings } from '../utils/server-settings'

/** Error code of the server for a project key it does not know */
const WIDGET_KEY_UNKNOWN = 'WIDGET_KEY_UNKNOWN'

/**
 * Outcome of the presence signal: 'key-unknown' — the server does not know the
 * project key; 'failed' — anything else went wrong (network, refused origin, 5xx)
 */
export type PresenceResult = 'ok' | 'key-unknown' | 'failed'

export class ChatHttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
    this.name = 'ChatHttpError'
  }
}

export class RateLimitError extends Error {
  constructor(
    message: string,
    public retryAfterSeconds: number
  ) {
    super(message)
    this.name = 'RateLimitError'
  }
}

export interface HistoryParams {
  limit?: number
  before?: string
  after?: string
}

/** Error code from the server's { success: false, error: { code } } answer, if there is one */
async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: string } } | null
    return body?.error?.code
  } catch {
    return undefined
  }
}

/**
 * How long the presence signal may wait for an answer. Past it the widget shows the
 * chat button anyway: only a definite "unknown key" answer may keep it hidden.
 */
export const PRESENCE_TIMEOUT_MS = 3000

/** How long the widget waits for its look from the server before it starts with the page config */
export const SETTINGS_TIMEOUT_MS = 3000

export class HttpClient {
  private isReinitializing = false

  constructor(
    private baseUrl: string,
    private key?: string
  ) {}

  /** Full server address of an endpoint with the project key */
  private url(endpoint: string): string {
    return withWidgetKey(`${this.baseUrl}${endpoint}`, this.key)
  }

  /**
   * Make raw HTTP request (no retry logic)
   */
  private async rawRequest<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const url = this.url(endpoint)

    // For POST requests without body, send empty JSON to satisfy Fastify's
    // Content-Type: application/json requirement
    const method = options.method?.toUpperCase()
    const needsBody = method === 'POST' || method === 'PUT' || method === 'PATCH'
    const body = options.body ?? (needsBody ? '{}' : undefined)

    const response = await fetch(url, {
      ...options,
      body,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      }
    })

    if (!response.ok) {
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After')
        errorLogger.logWarning('HTTP 429 rate limit', { endpoint, status: 429 })
        throw new RateLimitError(
          'Восстанавливаем соединение...',
          retryAfter ? parseInt(retryAfter, 10) : 60
        )
      }
      const text = await response.text().catch(() => 'Unknown error')
      // Log 4xx/5xx errors (except 401 which is handled separately)
      if (response.status !== 401) {
        errorLogger.logError(`HTTP ${response.status}`, { endpoint, status: response.status })
      }
      throw new ChatHttpError(response.status, text)
    }

    return response.json()
  }

  /**
   * Make HTTP request with automatic session recovery on 401
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    try {
      return await this.rawRequest<T>(endpoint, options)
    } catch (error) {
      // On 401, try to reinitialize session and retry once
      if (error instanceof ChatHttpError && error.status === 401 && !this.isReinitializing) {
        errorLogger.logWarning('Session not found, reinitializing', { endpoint })
        this.isReinitializing = true
        try {
          await this.init()
          return await this.rawRequest<T>(endpoint, options)
        } finally {
          this.isReinitializing = false
        }
      }
      throw error
    }
  }

  /**
   * Initialize chat session (uses rawRequest to avoid retry loop)
   *
   * The page address is sent explicitly: for a request to another origin the
   * browser cuts the Referer header down to the origin, so the server would
   * only see the domain instead of the page the visitor is writing from.
   */
  async init(): Promise<InitResponse> {
    return this.rawRequest<InitResponse>('/api/chat/init', {
      method: 'POST',
      body: JSON.stringify({ pageUrl: window.location.href })
    })
  }

  /**
   * Presence signal ("the widget is on this page") that also tells whether the
   * server knows the project key. No body and no Content-Type: a simple request
   * without a CORS preflight; the server takes the site from Origin. Never throws:
   * only a definitely unknown key may keep the chat button hidden.
   */
  async reportPresence(): Promise<PresenceResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, PRESENCE_TIMEOUT_MS)
    try {
      const response = await fetch(this.url('/api/chat/presence'), {
        method: 'POST',
        signal: controller.signal
      })
      if (response.ok) return 'ok'
      if (response.status === 404 && (await readErrorCode(response)) === WIDGET_KEY_UNKNOWN) {
        return 'key-unknown'
      }
      errorLogger.logWarning('Presence signal refused', {
        endpoint: '/api/chat/presence',
        status: response.status
      })
    } catch (error) {
      errorLogger.logWarning('Presence signal failed', {
        endpoint: '/api/chat/presence',
        reason: controller.signal.aborted ? 'timeout' : (error as Error).message
      })
    } finally {
      clearTimeout(timer)
    }
    return 'failed'
  }

  /**
   * Widget look from the project settings. A simple GET without Content-Type and
   * cookies: no CORS preflight. Never throws: null — the widget starts with the
   * page config alone (old server, network, refused origin, unknown key).
   */
  async getWidgetSettings(): Promise<ServerWidgetSettings | null> {
    const endpoint = '/api/chat/widget-settings'
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, SETTINGS_TIMEOUT_MS)
    try {
      const response = await fetch(this.url(endpoint), { signal: controller.signal })
      // 404: an old server without the address or an unknown key, which presence reports
      if (!response.ok) {
        if (response.status !== 404) {
          errorLogger.logWarning('Widget settings refused', { endpoint, status: response.status })
        }
        return null
      }
      const body = (await response.json()) as { data?: unknown } | null
      return isServerWidgetSettings(body?.data) ? body.data : null
    } catch (error) {
      errorLogger.logWarning('Widget settings failed', {
        endpoint,
        reason: controller.signal.aborted ? 'timeout' : (error as Error).message
      })
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Get message history
   */
  async getHistory(params: HistoryParams = {}): Promise<HistoryResponse> {
    const query = new URLSearchParams()

    if (params.limit) {
      query.set('limit', params.limit.toString())
    }
    if (params.before) {
      query.set('before', params.before)
    }
    if (params.after) {
      query.set('after', params.after)
    }

    const queryString = query.toString()
    const endpoint = queryString ? `/api/chat/history?${queryString}` : '/api/chat/history'

    return this.request<HistoryResponse>(endpoint)
  }

  /**
   * Get Telegram link
   */
  async linkTelegram(): Promise<TelegramLinkResponse> {
    return this.request<TelegramLinkResponse>('/api/chat/link-telegram', {
      method: 'POST'
    })
  }

  /**
   * Close chat ticket
   */
  async close(): Promise<void> {
    await this.request('/api/chat/close', {
      method: 'POST'
    })
  }

  /**
   * Get bot info (name, avatar)
   */
  async getBotInfo(): Promise<BotInfoResponse> {
    return this.rawRequest<BotInfoResponse>('/api/chat/bot-info')
  }

  /**
   * Upload a file
   */
  async uploadFile(
    file: File,
    onProgress?: (progress: number) => void
  ): Promise<FileUploadResponse> {
    const url = this.url('/api/chat/upload')
    const formData = new FormData()
    formData.append('file', file)

    // Use XMLHttpRequest for progress tracking
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && onProgress) {
          const progress = Math.round((e.loaded / e.total) * 100)
          onProgress(progress)
        }
      })

      xhr.addEventListener('load', () => {
        if (xhr.status === 429) {
          const retryAfter = xhr.getResponseHeader('Retry-After')
          errorLogger.logWarning('HTTP 429 rate limit', { endpoint: '/api/chat/upload', status: 429 })
          reject(new RateLimitError(
            'Слишком много запросов',
            retryAfter ? parseInt(retryAfter, 10) : 60
          ))
          return
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const response = JSON.parse(xhr.responseText) as FileUploadResponse
            resolve(response)
          } catch {
            reject(new ChatHttpError(xhr.status, 'Invalid JSON response'))
          }
        } else {
          if (xhr.status !== 401) {
            errorLogger.logError(`HTTP ${xhr.status}`, { endpoint: '/api/chat/upload', status: xhr.status })
          }
          try {
            const response = JSON.parse(xhr.responseText) as FileUploadResponse
            reject(new ChatHttpError(xhr.status, response.error?.message ?? 'Upload failed'))
          } catch {
            reject(new ChatHttpError(xhr.status, xhr.statusText))
          }
        }
      })

      xhr.addEventListener('error', () => {
        errorLogger.logError('Network error during upload', { endpoint: '/api/chat/upload' })
        reject(new ChatHttpError(0, 'Network error'))
      })

      xhr.addEventListener('abort', () => {
        reject(new ChatHttpError(0, 'Upload cancelled'))
      })

      xhr.open('POST', url)
      xhr.withCredentials = true
      xhr.send(formData)
    })
  }
}
