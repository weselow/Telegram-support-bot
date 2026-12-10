import { describe, expect, it } from 'vitest'
import { loginPathFor, safeReturnPath } from './return-path'

describe('return-path', () => {
  describe('safeReturnPath', () => {
    it.each([
      ['/projects/5/tickets/9', '/projects/5/tickets/9'],
      ['/projects/5/tickets?status=open#top', '/projects/5/tickets?status=open#top'],
      ['/invites', '/invites'],
    ])('should keep the cabinet address %s', (raw, expected) => {
      expect(safeReturnPath(raw)).toBe(expected)
    })

    it.each([
      null,
      '',
      '//evil.example',
      '//evil.example/projects',
      'https://evil.example/projects',
      'javascript:alert(1)',
      '/\\evil.example',
      '\\\\evil.example',
      'projects/5',
      '/login',
      '/login?next=/projects',
    ])('should fall back to the cabinet root for %s', (raw) => {
      expect(safeReturnPath(raw)).toBe('/')
    })
  })

  describe('loginPathFor', () => {
    it('should carry the address to return to', () => {
      expect(loginPathFor('/projects/5/tickets?status=open')).toBe(
        '/login?next=%2Fprojects%2F5%2Ftickets%3Fstatus%3Dopen',
      )
    })

    it('should not add a return address for the cabinet root', () => {
      expect(loginPathFor('/')).toBe('/login')
    })
  })
})
