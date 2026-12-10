/**
 * Session utilities for web chat
 *
 * Shared logic for parsing session ID from cookies.
 * Used by both HTTP routes and WebSocket handler.
 */

import { DEFAULT_PROJECT_ID } from '../../constants/project.js';

/** Имя cookie сессии проекта №1 — его же носят старые посетители боевых сайтов */
export const SESSION_COOKIE_NAME = 'webchat_session';
export const SESSION_COOKIE_MAX_AGE = 365 * 24 * 60 * 60; // 1 year in seconds
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Имя cookie сессии виджета проекта. У каждого проекта своё: на одном сайте
 * верхнего уровня (cookie разделены по нему) виджеты двух проектов держат две
 * независимые сессии. Проект №1 — прежнее имя, чтобы старые посетители
 * сохранили сессию.
 */
export function sessionCookieNameFor(projectId: number): string {
  return projectId === DEFAULT_PROJECT_ID
    ? SESSION_COOKIE_NAME
    : `${SESSION_COOKIE_NAME}_p${String(projectId)}`;
}

/**
 * Validate session ID as UUID v4
 *
 * @param sessionId - Session ID to validate
 * @returns true if valid UUID v4 format
 */
export function isValidSessionId(sessionId: string | undefined | null): sessionId is string {
  return !!sessionId && UUID_REGEX.test(sessionId);
}

/**
 * Parse session ID from cookie header
 *
 * Имя сравнивается целиком (начало строки или «; » перед ним, «=» после):
 * webchat_session не совпадает с webchat_session_p2 и наоборот.
 *
 * @param cookieHeader - The Cookie header value
 * @param cookieName - Имя cookie сессии проекта (sessionCookieNameFor)
 * @returns Session ID if valid UUID v4, null otherwise
 */
export function parseSessionIdFromCookie(
  cookieHeader: string | undefined,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;

  const regex = new RegExp(`(?:^|;\\s*)${cookieName}=([^;]*)`);
  const match = regex.exec(cookieHeader);
  const sessionId = match?.[1]?.trim() ?? null;

  if (!isValidSessionId(sessionId)) {
    return null;
  }

  return sessionId;
}
