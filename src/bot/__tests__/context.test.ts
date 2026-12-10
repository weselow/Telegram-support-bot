import { describe, it, expect, vi } from 'vitest';
import { requireSupportDesk, supportDeskOf, type BotContext } from '../context.js';

vi.mock('../../utils/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const api = { sendMessage: vi.fn() };

function contextOf(groupId: number | null): BotContext {
  return { api, project: { projectId: 7, connectionId: 'connection-7', groupId } } as unknown as BotContext;
}

describe('context', () => {
  describe('supportDeskOf', () => {
    it('should give the bot of the update and the support group of its project', () => {
      expect(supportDeskOf(contextOf(-1007000000007))).toEqual({
        api,
        projectId: 7,
        groupId: -1007000000007,
      });
    });

    it('should give nothing when the project has no support group', () => {
      expect(supportDeskOf(contextOf(null))).toBeNull();
    });
  });

  describe('requireSupportDesk', () => {
    it('should give the desk of a project with a support group', () => {
      expect(requireSupportDesk(contextOf(-1007000000007)).groupId).toBe(-1007000000007);
    });

    it('should fail loudly when a support group handler runs without a group', () => {
      expect(() => requireSupportDesk(contextOf(null))).toThrow(
        'Support group handler called for project 7 without a group'
      );
    });
  });
});
