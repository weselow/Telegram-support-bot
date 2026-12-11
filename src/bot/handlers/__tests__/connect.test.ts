import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connectHandler } from '../connect.js';
import type { BotContext } from '../../context.js';

vi.mock('../../../services/wizard-group.service.js', () => ({ connectGroupByCode: vi.fn() }));

function ctxWith(text: string, reply = vi.fn()) {
  return {
    ctx: { message: { text }, chat: { id: -100, type: 'supergroup' }, from: { id: 100 }, reply, api: {}, me: { id: 77 }, project: { projectId: 7 } } as unknown as BotContext,
    reply,
  };
}

describe('connect', () => {
  beforeEach(() => vi.clearAllMocks());

  it('should answer a command without a code and not call the service', async () => {
    const { connectGroupByCode } = await import('../../../services/wizard-group.service.js');
    const { ctx, reply } = ctxWith('/connect');
    await connectHandler(ctx);
    expect(reply).toHaveBeenCalledWith('Неверный код. Получите новый код в кабинете.');
    expect(connectGroupByCode).not.toHaveBeenCalled();
  });

  it.each([
    ['INVALID_CODE', 'Неверный код. Получите новый код в кабинете.'],
    ['EXPIRED', 'Код устарел. Получите новый код в кабинете.'],
    ['LINKED', 'Группа подключена к проекту.'],
  ] as const)('should answer %s in the group', async (outcome, text) => {
    const { connectGroupByCode } = await import('../../../services/wizard-group.service.js');
    vi.mocked(connectGroupByCode).mockResolvedValue(outcome);
    const { ctx, reply } = ctxWith('/connect abcdefgh');
    await connectHandler(ctx);
    expect(connectGroupByCode).toHaveBeenCalledWith(expect.objectContaining({ code: 'ABCDEFGH', projectId: 7, chatId: -100, fromId: 100, botId: 77 }));
    expect(reply).toHaveBeenCalledWith(text);
  });

  it.each(['REFUSED', 'IGNORED'] as const)('should stay silent in the group on %s', async (outcome) => {
    const { connectGroupByCode } = await import('../../../services/wizard-group.service.js');
    vi.mocked(connectGroupByCode).mockResolvedValue(outcome);
    const { ctx, reply } = ctxWith('/connect ABCDEFGH');
    await connectHandler(ctx);
    expect(reply).not.toHaveBeenCalled();
  });
});
