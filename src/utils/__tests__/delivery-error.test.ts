import { describe, it, expect } from 'vitest';
import { GrammyError } from 'grammy';
import { describeDeliveryError } from '../delivery-error.js';

describe('delivery-error', () => {
  describe('describeDeliveryError', () => {
    it('should take the description of a Telegram error without the call details', () => {
      const error = new GrammyError(
        'Call to sendMessage failed',
        { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
        'sendMessage',
        {}
      );

      expect(describeDeliveryError(error)).toBe('Forbidden: bot was blocked by the user');
    });

    it('should take the message of any other error', () => {
      expect(describeDeliveryError(new Error('Socket closed'))).toBe('Socket closed');
    });

    it('should keep a refusal code as it is', () => {
      expect(describeDeliveryError('bot_not_running')).toBe('bot_not_running');
    });

    it('should cut a very long reason', () => {
      expect(describeDeliveryError(new Error('x'.repeat(2000)))).toHaveLength(500);
    });
  });
});
