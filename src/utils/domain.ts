/**
 * Приведение домена к одному виду — единственное место, где это делается.
 *
 * Им пользуются проверка источника виджета (cors.ts) и запись доменов проекта
 * в базу (project-domain.repository.ts): домен из настроек и домен из базы
 * сравниваются с заголовком Origin как простые строки, поэтому вид у них один.
 */

import { domainToASCII } from 'url';

/**
 * Host in the form a browser sends it: ascii and lower case
 *
 * A browser never sends a domain in cyrillic — сервер-для-1с.рф arrives in the
 * Origin header as xn----1-eddldb4czbcgk3p.xn--p1ai. Settings are compared with
 * that header as plain strings, so a domain written in cyrillic would never
 * match anything. Both ways of writing it are brought to the same form here.
 *
 * Anything that is not a domain at all (an IP address, a broken entry) is kept
 * as written: it either matches a host as is or does not match at all.
 */
export function toAsciiHost(host: string): string {
  return domainToASCII(host) || host.toLowerCase();
}

/**
 * Normalize a domain entry to a bare hostname: no scheme, path or port,
 * lower case, cyrillic in punycode. An empty entry gives an empty string.
 *
 * @example
 * normalizeDomain(' https://example.com/ ') → 'example.com'
 * normalizeDomain('clientsite.test') → 'clientsite.test'
 * normalizeDomain('сервер-для-1с.рф') → 'xn----1-eddldb4czbcgk3p.xn--p1ai'
 */
export function normalizeDomain(entry: string): string {
  const trimmed = entry.trim();
  if (!trimmed) {
    return '';
  }

  const withoutScheme = trimmed.replace(/^[a-z]+:\/\//i, '');
  const host = withoutScheme.split('/')[0] ?? '';
  return toAsciiHost(host.split(':')[0] ?? '');
}
