import { beforeEach, describe, expect, it, vi } from 'vitest';

const { record, captureError } = vi.hoisted(() => ({
  record: vi.fn(), captureError: vi.fn(),
}));
vi.mock('../../db/repositories/project-event.repository.js', () => ({
  projectEventRepository: { record },
}));
vi.mock('../../utils/logger.js', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../config/sentry.js', () => ({ captureError }));
vi.mock('../../db/repositories/telegram-connection.repository.js', () => ({
  telegramConnectionRepository: { changeStatus: vi.fn().mockResolvedValue(true) },
}));
vi.mock('../../db/repositories/project.repository.js', () => ({ projectRepository: { findById: vi.fn().mockResolvedValue(null) } }));
vi.mock('../../db/repositories/account.repository.js', () => ({ accountRepository: { findById: vi.fn() } }));
vi.mock('../../bot/bot-registry.js', () => ({ getProjectBot: vi.fn() }));
vi.mock('../../bot/service-bot.js', () => ({ getServiceBot: vi.fn() }));

import { recordProjectEvent, recordTelegramFailure } from '../project-event.service.js';
import { telegramConnectionRepository } from '../../db/repositories/telegram-connection.repository.js';

describe('project-event.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    record.mockResolvedValue(undefined);
  });

  it('should change connection status on 401 from Telegram', async () => {
    await recordTelegramFailure(7, { error_code: 401 }, 'group');
    expect(telegramConnectionRepository.changeStatus).toHaveBeenCalledWith(7, 'TOKEN_REVOKED');
  });

  it('should store only our text for a token revoked event, not the raw Telegram description', async () => {
    await recordTelegramFailure(7, { error_code: 401, description: 'secret-token: чужие данные' }, 'group');
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({
      kind: 'BOT', code: 'TOKEN_REVOKED', severity: 'ERROR',
      message: 'Токен бота отозван. Подключите бота снова.',
    }));
    expect(JSON.stringify(record.mock.calls)).not.toContain('secret-token');
  });

  it.each([
    'Forbidden: bot was blocked by the user',
    'Forbidden: user is deactivated',
    "Forbidden: bot can't initiate conversation with a user",
  ])('should not write a project event for 403 on the visitor side: %s', async (description) => {
    await recordTelegramFailure(7, { error_code: 403, description }, 'visitor');
    expect(record).not.toHaveBeenCalled();
  });

  it('should write GROUP_ACCESS_LOST for 403 on the group side', async () => {
    await recordTelegramFailure(7, { error_code: 403, description: 'Forbidden: bot was kicked' }, 'group');
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({ kind: 'GROUP', code: 'GROUP_ACCESS_LOST', severity: 'ERROR' }));
  });

  it('should write TOKEN_REVOKED for 404', async () => {
    await recordTelegramFailure(7, { error_code: 404, description: 'Not Found' }, 'group');
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({ kind: 'BOT', code: 'TOKEN_REVOKED' }));
  });

  it('should write RATE_LIMITED as a warning for 429', async () => {
    await recordTelegramFailure(7, { error_code: 429, description: 'secret-token: retry later' }, 'visitor');
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({
      kind: 'DELIVERY', code: 'RATE_LIMITED', severity: 'WARNING',
    }));
    expect(JSON.stringify(record.mock.calls)).not.toContain('secret-token');
  });

  it.each([
    ['a 500 error', { error_code: 500 }],
    ['an error without a code', new Error('network down')],
    ['a non-object', 'boom'],
  ])('should write DELIVERY_FAILED for %s', async (_name, error) => {
    await recordTelegramFailure(7, error, 'group');
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({ kind: 'DELIVERY', code: 'DELIVERY_FAILED', severity: 'ERROR' }));
  });

  it('should not fail delivery when writing the event fails', async () => {
    record.mockRejectedValue(new Error('database unavailable'));
    await expect(recordProjectEvent(7, { kind: 'DELIVERY', code: 'DELIVERY_FAILED', severity: 'ERROR' }))
      .resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ action: 'record_project_event' }));
  });
});
