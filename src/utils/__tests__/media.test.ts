import { describe, it, expect, vi } from 'vitest';
import { restoreSendableContent } from '../media.js';

vi.mock('../media-url.js', () => ({
  signMediaPath: vi.fn(),
}));

const stored = { text: null, mediaFileId: null, mediaType: null, mediaDuration: null };

describe('media', () => {
  describe('restoreSendableContent', () => {
    it('should restore a text message', () => {
      expect(restoreSendableContent({ ...stored, text: 'Здравствуйте' })).toEqual({
        text: 'Здравствуйте',
      });
    });

    it('should restore an attachment with its caption', () => {
      expect(
        restoreSendableContent({
          ...stored,
          text: 'Счёт',
          mediaFileId: 'doc-1',
          mediaType: 'DOCUMENT',
        })
      ).toEqual({
        text: 'Счёт',
        mediaFileId: 'doc-1',
        mediaType: 'DOCUMENT',
        mediaDuration: undefined,
      });
    });

    it('should drop the history placeholder of an attachment without caption', () => {
      expect(
        restoreSendableContent({
          ...stored,
          text: '[Голосовое сообщение]',
          mediaFileId: 'voice-1',
          mediaType: 'VOICE',
          mediaDuration: 7,
        })
      ).toEqual({ text: '', mediaFileId: 'voice-1', mediaType: 'VOICE', mediaDuration: 7 });
    });

    it('should refuse an upload that never reached Telegram', () => {
      expect(
        restoreSendableContent({ ...stored, text: '📎 big.pdf', mediaType: 'DOCUMENT' })
      ).toBeNull();
    });

    it('should refuse a contact and a location: only the placeholder is stored', () => {
      expect(restoreSendableContent({ ...stored, text: '[Контакт]' })).toBeNull();
      expect(restoreSendableContent({ ...stored, text: '[Геопозиция]' })).toBeNull();
    });

    it('should refuse an empty record', () => {
      expect(restoreSendableContent(stored)).toBeNull();
    });
  });
});
