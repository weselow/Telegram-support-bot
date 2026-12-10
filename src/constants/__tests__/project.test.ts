import { DEFAULT_PROJECT_LIMIT, projectLimitOf } from '../project.js';

describe('project', () => {
  describe('projectLimitOf', () => {
    it('should use the default limit when the account has none', () => {
      expect(projectLimitOf({ projectLimit: null })).toBe(DEFAULT_PROJECT_LIMIT);
    });

    it('should use the account limit when it is set', () => {
      expect(projectLimitOf({ projectLimit: 12 })).toBe(12);
    });

    it('should keep a zero limit instead of falling back to the default', () => {
      expect(projectLimitOf({ projectLimit: 0 })).toBe(0);
    });
  });
});
