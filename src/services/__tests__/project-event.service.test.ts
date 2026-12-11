import { beforeEach, describe, expect, it, vi } from 'vitest';

const { record, serverError, captureError } = vi.hoisted(() => ({
  record: vi.fn(), serverError: vi.fn(), captureError: vi.fn(),
}));
vi.mock('../../db/repositories/project-event.repository.js', () => ({
  projectEventRepository: { record },
}));
vi.mock('../../utils/logger.js', () => ({ logger: { error: serverError } }));
vi.mock('../../config/sentry.js', () => ({ captureError }));

import { recordProjectEvent, recordTelegramFailure } from '../project-event.service.js';

describe('project-event.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    record.mockResolvedValue(undefined);
  });

  it('should store only our text for a token revoked event, not the raw Telegram description', async () => {
    await recordTelegramFailure(7, { error_code: 401, description: 'secret-token: чужие данные' });
    expect(record).toHaveBeenCalledWith(7, expect.objectContaining({
      kind: 'BOT', code: 'TOKEN_REVOKED', severity: 'ERROR',
      message: 'Токен бота отозван. Подключите бота снова.',
    }));
    expect(JSON.stringify(record.mock.calls)).not.toContain('secret-token');
  });

  it('should not write a project event when the visitor blocked the bot', async () => {
    await recordTelegramFailure(7, { error_code: 403, description: 'Forbidden: bot was blocked by the user' });
    expect(record).not.toHaveBeenCalled();
  });

  it('should log the raw Telegram error to the server journal only', async () => {
    const error = { error_code: 429, description: 'secret-token: retry later' };
    await recordTelegramFailure(7, error);
    expect(serverError).toHaveBeenCalledWith(expect.objectContaining({ error }), expect.any(String));
    expect(JSON.stringify(record.mock.calls)).not.toContain('secret-token');
  });

  it('should not fail delivery when writing the event fails', async () => {
    record.mockRejectedValue(new Error('database unavailable'));
    await expect(recordProjectEvent(7, { kind: 'DELIVERY', code: 'DELIVERY_FAILED', severity: 'ERROR' }))
      .resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ action: 'record_project_event' }));
  });
});
