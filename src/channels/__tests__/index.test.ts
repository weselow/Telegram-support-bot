import { describe, it, expect } from 'vitest';
import { getVisitorChannels, visitorChannels } from '../index.js';
import { webVisitor } from '../web-visitor.js';

describe('channels', () => {
  describe('getVisitorChannels', () => {
    it('should return Telegram first, then the widget, when both are linked', () => {
      expect(getVisitorChannels({ tgUserId: 123n, webSessionId: 'session-1' })).toEqual([
        'TELEGRAM',
        'WEB',
      ]);
    });

    it('should return only Telegram for a visitor without a widget session', () => {
      expect(getVisitorChannels({ tgUserId: 123n, webSessionId: null })).toEqual(['TELEGRAM']);
    });

    it('should return only the widget for a visitor without Telegram', () => {
      expect(getVisitorChannels({ tgUserId: null, webSessionId: 'session-1' })).toEqual(['WEB']);
    });

    it('should return nothing for a visitor with no channels', () => {
      expect(getVisitorChannels({ tgUserId: null, webSessionId: null })).toEqual([]);
    });
  });

  describe('visitorChannels', () => {
    it('should map the WEB channel to the widget module', () => {
      expect(visitorChannels.WEB).toBe(webVisitor);
    });
  });
});
