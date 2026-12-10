import { describe, it, expect } from 'vitest';
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE,
  UUID_REGEX,
  isValidSessionId,
  parseSessionIdFromCookie,
  sessionCookieNameFor,
} from '../session.js';

describe('Session utilities', () => {
  describe('Constants', () => {
    it('should have correct cookie name', () => {
      expect(SESSION_COOKIE_NAME).toBe('webchat_session');
    });

    it('should have correct cookie max age (1 year)', () => {
      expect(SESSION_COOKIE_MAX_AGE).toBe(365 * 24 * 60 * 60);
    });

    it('should have correct UUID regex', () => {
      expect(UUID_REGEX.test('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
      expect(UUID_REGEX.test('550E8400-E29B-41D4-A716-446655440000')).toBe(true);
      expect(UUID_REGEX.test('not-a-uuid')).toBe(false);
    });
  });

  describe('isValidSessionId', () => {
    it('should return true for valid UUID v4', () => {
      expect(isValidSessionId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    });

    it('should return true for uppercase UUID', () => {
      expect(isValidSessionId('550E8400-E29B-41D4-A716-446655440000')).toBe(true);
    });

    it('should return false for undefined', () => {
      expect(isValidSessionId(undefined)).toBe(false);
    });

    it('should return false for null', () => {
      expect(isValidSessionId(null)).toBe(false);
    });

    it('should return false for empty string', () => {
      expect(isValidSessionId('')).toBe(false);
    });

    it('should return false for invalid format', () => {
      expect(isValidSessionId('not-a-uuid')).toBe(false);
      expect(isValidSessionId('550e8400-e29b-41d4-a716')).toBe(false);
      expect(isValidSessionId('550e8400e29b41d4a716446655440000')).toBe(false);
    });

    it('should return false for UUID v1 (wrong version)', () => {
      // UUID v1 has version 1 in position 14
      expect(isValidSessionId('550e8400-e29b-11d4-a716-446655440000')).toBe(false);
    });

    it('should return false for UUID with wrong variant', () => {
      // Valid UUID v4 has variant bits 10xx (8, 9, a, b)
      expect(isValidSessionId('550e8400-e29b-41d4-0716-446655440000')).toBe(false);
    });
  });

  describe('parseSessionIdFromCookie', () => {
    it('should return null for undefined cookie', () => {
      expect(parseSessionIdFromCookie(undefined, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should return null for empty cookie', () => {
      expect(parseSessionIdFromCookie('', SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should extract session ID from simple cookie', () => {
      const cookie = 'webchat_session=550e8400-e29b-41d4-a716-446655440000';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBe('550e8400-e29b-41d4-a716-446655440000');
    });

    it('should extract session ID from cookie with multiple values', () => {
      const cookie =
        'other=value; webchat_session=550e8400-e29b-41d4-a716-446655440000; another=test';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBe('550e8400-e29b-41d4-a716-446655440000');
    });

    it('should return null when session cookie not present', () => {
      const cookie = 'other=value; another=test';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should return null for invalid UUID in cookie', () => {
      const cookie = 'webchat_session=not-a-valid-uuid';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should return null for empty session value', () => {
      const cookie = 'webchat_session=';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should handle uppercase UUID in cookie', () => {
      const cookie = 'webchat_session=550E8400-E29B-41D4-A716-446655440000';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBe('550E8400-E29B-41D4-A716-446655440000');
    });
    it('should not take the cookie of another project for a name that is its prefix', () => {
      const cookie = 'webchat_session_p2=550e8400-e29b-41d4-a716-446655440000';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should not take the cookie of project 1 for a longer name', () => {
      const cookie = 'webchat_session=550e8400-e29b-41d4-a716-446655440000';
      expect(parseSessionIdFromCookie(cookie, 'webchat_session_p2')).toBeNull();
    });

    it('should not match a name that ends with the cookie name', () => {
      const cookie = 'old_webchat_session=550e8400-e29b-41d4-a716-446655440000';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBeNull();
    });

    it('should pick the cookie of its project when both are present', () => {
      const cookie =
        'webchat_session=550e8400-e29b-41d4-a716-446655440000; ' +
        'webchat_session_p2=650e8400-e29b-41d4-a716-446655440000';
      expect(parseSessionIdFromCookie(cookie, SESSION_COOKIE_NAME)).toBe(
        '550e8400-e29b-41d4-a716-446655440000'
      );
      expect(parseSessionIdFromCookie(cookie, 'webchat_session_p2')).toBe(
        '650e8400-e29b-41d4-a716-446655440000'
      );
    });
  });

  describe('sessionCookieNameFor', () => {
    it('should keep the old name for project 1', () => {
      expect(sessionCookieNameFor(1)).toBe('webchat_session');
    });

    it('should add the project number for other projects', () => {
      expect(sessionCookieNameFor(2)).toBe('webchat_session_p2');
      expect(sessionCookieNameFor(15)).toBe('webchat_session_p15');
    });
  });
});
