import { describe, expect, it } from 'vitest'
import { isProjectId } from './project-id'

describe('project-id', () => {
  describe('isProjectId', () => {
    it.each(['1', '5', '9007199254740991'])('should accept %s', (value) => {
      expect(isProjectId(value)).toBe(true)
    })

    it.each([undefined, '', 'abc', '0', '-1', '05', '1.5', '5abc', '9007199254740993'])(
      'should reject %s',
      (value) => {
        expect(isProjectId(value)).toBe(false)
      },
    )
  })
})
