/**
 * CORS utilities for origin validation
 *
 * A widget request is accepted from the sites of its project (project_domains,
 * or any site when the project allows it) and from the service itself:
 * the base domain of SUPPORT_DOMAIN and its subdomains, for every project.
 */

import { env } from '../config/env.js';
import { toAsciiHost } from './domain.js';

/** What the origin check needs to know about a project */
export interface ProjectOriginPolicy {
  /** Accept the widget on any site — the domain check is off */
  allowAnyOrigin: boolean;
  /** Domains of the project as stored: lower case, punycode */
  domains: readonly string[];
}

/**
 * Whether the value is an origin a browser could have sent.
 *
 * Even with the domain check off the origin has to be an http(s) address:
 * it is echoed back in Access-Control-Allow-Origin, and addresses like
 * file:// or chrome-extension:// are not sites the widget is embedded on.
 */
export function isHttpOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return false;
  }

  try {
    const { protocol } = new URL(origin);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Extract base domain (last 2 parts) from a hostname
 *
 * @example
 * getBaseDomain('chat.clientsite.test') → 'clientsite.test'
 * getBaseDomain('api.staging.example.com') → 'example.com'
 * getBaseDomain('localhost') → 'localhost'
 */
export function getBaseDomain(hostname: string): string {
  // Remove port if present
  const host = hostname.split(':')[0] ?? hostname;

  const parts = host.split('.');
  if (parts.length >= 2) {
    return parts.slice(-2).join('.');
  }
  return host;
}

/**
 * Check if an origin is allowed based on the base domain
 *
 * Allowed:
 * - Exact match: https://clientsite.test
 * - Subdomain match: https://*.clientsite.test
 * - In development: http://localhost:*
 *
 * @param origin - The Origin header value
 * @param baseDomain - The base domain to check against
 * @returns true if origin is allowed
 */
export function isOriginAllowed(origin: string | undefined, baseDomain: string): boolean {
  if (!origin || !baseDomain) {
    return false;
  }

  try {
    const url = new URL(origin);
    const host = url.hostname;

    // Exact match: clientsite.test
    if (host === baseDomain) {
      return true;
    }

    // Subdomain match: *.clientsite.test
    if (host.endsWith('.' + baseDomain)) {
      return true;
    }

    // Development mode: allow localhost
    if (env.NODE_ENV === 'development' && host === 'localhost') {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Get the base domain from SUPPORT_DOMAIN environment variable
 *
 * @returns Base domain or empty string if not configured
 */
export function getConfiguredBaseDomain(): string {
  if (!env.SUPPORT_DOMAIN) {
    return '';
  }
  return toAsciiHost(getBaseDomain(env.SUPPORT_DOMAIN));
}

/**
 * Domains a project's widget is accepted on: the service itself plus the
 * domains of the project. Each allows itself and its subdomains, never its
 * parent domain — the same semantics the ALLOWED_ORIGINS entries had.
 */
function getProjectDomains(project: ProjectOriginPolicy): string[] {
  const serviceDomain = getConfiguredBaseDomain();
  return serviceDomain ? [serviceDomain, ...project.domains] : [...project.domains];
}

/**
 * Whether the origin check applies to the project at all. With nothing to
 * compare against every origin would be rejected, so the WebSocket skips the
 * check instead of blocking everyone (no SUPPORT_DOMAIN, no project domains).
 */
export function isOriginCheckEnabled(project: ProjectOriginPolicy): boolean {
  return project.allowAnyOrigin || getProjectDomains(project).length > 0;
}

/**
 * Validate origin against the project and SUPPORT_DOMAIN
 *
 * With allowAnyOrigin any site is accepted, but a request still has to carry
 * an http(s) Origin header — a request without one is nobody's site.
 *
 * @param origin - The Origin header value
 * @param project - Origin policy of the project the widget key belongs to
 * @returns true if origin is allowed
 */
export function isOriginAllowedForProject(
  origin: string | undefined,
  project: ProjectOriginPolicy
): boolean {
  if (project.allowAnyOrigin) {
    return isHttpOrigin(origin);
  }

  return getProjectDomains(project).some((domain) => isOriginAllowed(origin, domain));
}
