/**
 * Public project key on server addresses.
 *
 * The server finds the project of a widget request by the key url parameter
 * (not a header: a custom header would add a CORS preflight to every request).
 * Without a key the server takes project 1, so the old embed code keeps working.
 */

/** Add the project key to a server address; without a key the address is left as is. */
export function withWidgetKey(url: string, key: string | undefined): string {
  if (!key) return url

  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}key=${encodeURIComponent(key)}`
}
