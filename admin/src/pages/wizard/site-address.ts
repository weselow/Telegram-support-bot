/**
 * Похоже ли введённое на адрес сайта — та же проверка, что на сервере
 * (toSiteDomain в src/services/wizard.service.ts), чтобы показать ошибку у поля
 * сразу. Решает всё равно сервер; здесь проверка не мягче серверной.
 */

/** Часть имени узла: буквы, цифры и дефис не по краям, до 63 знаков */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOST_PATTERN = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`)
/** В последней части (зона) есть буква: 192.168.0.1 — не адрес сайта */
const ZONE_WITH_LETTER = /\.[a-z0-9-]*[a-z][a-z0-9-]*$/
const HOST_MAX_LENGTH = 253

/** Имя узла из введённого: без схемы, пути, запроса и порта */
function hostOf(entry: string): string {
  const withoutScheme = entry.trim().replace(/^[a-z]+:\/\//i, '')
  const host = withoutScheme.split(/[/?#]/)[0] ?? ''
  return host.split(':')[0] ?? ''
}

export function isSiteAddress(entry: string): boolean {
  const host = hostOf(entry)
  if (host === '' || /[\s@]/.test(host)) {
    return false
  }
  let ascii: string
  try {
    // Браузер сам переводит кириллицу в punycode и приводит к нижнему регистру
    ascii = new URL(`http://${host}`).hostname
  } catch {
    return false
  }
  return ascii.length <= HOST_MAX_LENGTH && HOST_PATTERN.test(ascii) && ZONE_WITH_LETTER.test(ascii)
}
