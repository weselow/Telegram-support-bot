const ORIGIN = 'http://cabinet.invalid'

/** Где кабинет откроется после входа, если адреса возврата нет или он чужой */
export const DEFAULT_RETURN_PATH = '/'

/**
 * Адрес возврата после входа из ?next=. Принимается только путь внутри
 * кабинета (без /admin, как в маршрутах): //evil.example, https://..., обратные
 * косые и сам экран входа отбрасываются — защита от открытой переадресации.
 */
export function safeReturnPath(raw: string | null): string {
  if (raw === null || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return DEFAULT_RETURN_PATH
  }
  const url = new URL(raw, ORIGIN)
  if (url.origin !== ORIGIN || url.pathname === '/login') {
    return DEFAULT_RETURN_PATH
  }
  return url.pathname + url.search + url.hash
}

/** Адрес экрана входа, который вернёт на path после входа */
export function loginPathFor(path: string): string {
  return path === DEFAULT_RETURN_PATH ? '/login' : `/login?next=${encodeURIComponent(path)}`
}
