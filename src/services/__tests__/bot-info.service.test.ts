import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  getBotInfo,
  getBotAvatar,
  clearBotInfoCache,
  forgetProjectBotInfo,
} from '../bot-info.service.js';

// Бот проекта берётся из реестра ботов
vi.mock('../../bot/bot-registry.js', () => ({
  getProjectBot: vi.fn(),
}));

// Mock logger
vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

interface FakeBot {
  api: {
    getMe: Mock;
    getUserProfilePhotos: Mock;
    getFile: Mock;
  };
  token: string;
}

function createBot(token: string): FakeBot {
  return {
    api: { getMe: vi.fn(), getUserProfilePhotos: vi.fn(), getFile: vi.fn() },
    token,
  };
}

describe('bot-info.service', () => {
  let bot: FakeBot;
  let getProjectBot: Mock;
  let warn: Mock;
  let debug: Mock;
  let error: Mock;

  const mockBotUser = {
    id: 123456789,
    is_bot: true,
    first_name: 'Support',
    last_name: 'Bot',
    username: 'support_bot',
  };

  const mockPhotos = {
    total_count: 1,
    photos: [[{ file_id: 'photo-file-id', width: 160, height: 160 }]],
  };

  const mockFile = {
    file_id: 'photo-file-id',
    file_path: 'photos/file_0.jpg',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    clearBotInfoCache();

    bot = createBot('test-bot-token');
    getProjectBot = (await import('../../bot/bot-registry.js')).getProjectBot as Mock;
    getProjectBot.mockReturnValue(bot);
    const { logger } = await import('../../utils/logger.js');
    warn = logger.warn as Mock;
    debug = logger.debug as Mock;
    error = logger.error as Mock;
  });

  describe('getBotInfo', () => {
    it('should return bot info with proxy avatar URL', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);

      const result = await getBotInfo(1);

      expect(result).toEqual({
        name: 'Support Bot',
        username: 'support_bot',
        avatarUrl: '/api/chat/bot-avatar',
      });
      expect(bot.api.getMe).toHaveBeenCalledTimes(1);
    });

    it('should return bot info with only first_name when no last_name', async () => {
      bot.api.getMe.mockResolvedValue({
        ...mockBotUser,
        last_name: undefined,
      });

      const result = await getBotInfo(1);

      expect(result.name).toBe('Support');
      expect(result.avatarUrl).toBe('/api/chat/bot-avatar');
    });

    it('should lead the avatar of project B to the bot of project B by its key', async () => {
      const keyB = 'pk_' + 'b'.repeat(32);
      bot.api.getMe.mockResolvedValue(mockBotUser);

      const result = await getBotInfo(3, keyB);

      expect(result.avatarUrl).toBe(`/api/chat/bot-avatar?key=${keyB}`);
      expect(getProjectBot).toHaveBeenCalledWith(3);
    });

    it('should give the key in the avatar URL from the cache and in the fallback', async () => {
      const keyB = 'pk_' + 'b'.repeat(32);
      bot.api.getMe.mockResolvedValue(mockBotUser);
      await getBotInfo(3);

      const cached = await getBotInfo(3, keyB);
      getProjectBot.mockReturnValue(null);
      const fallback = await getBotInfo(4, keyB);

      expect(cached.avatarUrl).toBe(`/api/chat/bot-avatar?key=${keyB}`);
      expect(fallback.avatarUrl).toBe(`/api/chat/bot-avatar?key=${keyB}`);
    });

    it('should return cached info on second call', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);

      const result1 = await getBotInfo(1);
      const result2 = await getBotInfo(1);

      expect(result1).toEqual(result2);
      expect(bot.api.getMe).toHaveBeenCalledTimes(1);
    });

    it('should refresh cache after TTL expires', async () => {
      vi.useFakeTimers();

      bot.api.getMe.mockResolvedValue(mockBotUser);

      await getBotInfo(1);
      expect(bot.api.getMe).toHaveBeenCalledTimes(1);

      // Advance time by 1 hour + 1ms (TTL is 1 hour)
      vi.advanceTimersByTime(60 * 60 * 1000 + 1);

      await getBotInfo(1);
      expect(bot.api.getMe).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
    });

    it('should return cached info when API fails', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);

      // First call - cache the result
      const cachedResult = await getBotInfo(1);

      // Clear mock and simulate API failure
      vi.useFakeTimers();
      vi.advanceTimersByTime(60 * 60 * 1000 + 1); // Expire cache
      bot.api.getMe.mockRejectedValue(new Error('API error'));

      const result = await getBotInfo(1);

      expect(result).toEqual(cachedResult);

      vi.useRealTimers();
    });

    it('should return default fallback when API fails and no cache', async () => {
      bot.api.getMe.mockRejectedValue(new Error('API error'));

      const result = await getBotInfo(1);

      expect(result).toEqual({
        name: 'Поддержка',
        username: '',
        avatarUrl: '/api/chat/bot-avatar',
      });
    });
  });

  describe('getBotAvatar', () => {
    it('should return avatar binary when bot has avatar', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);

      const mockImageData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: () => Promise.resolve(mockImageData.buffer),
      });

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/png');
      expect(result.data).toBeInstanceOf(Buffer);
      expect(bot.api.getUserProfilePhotos).toHaveBeenCalledWith(123456789, { limit: 1 });
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.telegram.org/file/bottest-bot-token/photos/file_0.jpg'
      );
    });

    it('should return placeholder when bot has no photos', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue({ total_count: 0, photos: [] });

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/svg+xml');
      expect(result.data.toString()).toContain('<svg');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should return placeholder when getUserProfilePhotos fails', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockRejectedValue(new Error('API error'));

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/svg+xml');
    });

    it('should return placeholder when file has no path', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue({ file_id: 'photo-file-id' });

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/svg+xml');
    });

    it('should return placeholder when fetch fails', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);
      mockFetch.mockResolvedValue({ ok: false, status: 404 });

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/svg+xml');
    });

    it('should cache avatar binary', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);

      const mockImageData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: () => Promise.resolve(mockImageData.buffer),
      });

      await getBotAvatar(1);
      await getBotAvatar(1);

      expect(bot.api.getMe).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should refresh avatar cache after TTL expires', async () => {
      vi.useFakeTimers();

      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);

      const mockImageData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: () => Promise.resolve(mockImageData.buffer),
      });

      await getBotAvatar(1);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Advance time by 1 hour + 1ms
      vi.advanceTimersByTime(60 * 60 * 1000 + 1);

      await getBotAvatar(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
    });
  });

  describe('per project', () => {
    const imageResponse = {
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
    };

    it('should ask the bot of the given project and cache each project apart', async () => {
      const projectTwoBot = createBot('project-two-token');
      projectTwoBot.api.getMe.mockResolvedValue({
        ...mockBotUser,
        first_name: 'Two',
        last_name: undefined,
        username: 'two_bot',
      });
      bot.api.getMe.mockResolvedValue(mockBotUser);
      getProjectBot.mockImplementation((projectId: number) =>
        projectId === 2 ? projectTwoBot : bot
      );

      const first = await getBotInfo(1);
      const second = await getBotInfo(2);
      await getBotInfo(2);

      expect(first.username).toBe('support_bot');
      expect(second).toEqual({
        name: 'Two',
        username: 'two_bot',
        avatarUrl: '/api/chat/bot-avatar',
      });
      expect(getProjectBot).toHaveBeenCalledWith(2);
      expect(projectTwoBot.api.getMe).toHaveBeenCalledTimes(1);
      expect(bot.api.getMe).toHaveBeenCalledTimes(1);
    });

    it('should download the avatar with the token of the project bot', async () => {
      const projectTwoBot = createBot('project-two-token');
      projectTwoBot.api.getMe.mockResolvedValue(mockBotUser);
      projectTwoBot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      projectTwoBot.api.getFile.mockResolvedValue(mockFile);
      getProjectBot.mockReturnValue(projectTwoBot);
      mockFetch.mockResolvedValue(imageResponse);

      await getBotAvatar(2);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.telegram.org/file/botproject-two-token/photos/file_0.jpg'
      );
    });

    it('should return the fallback info when the project bot is not running', async () => {
      getProjectBot.mockReturnValue(null);

      const result = await getBotInfo(3);

      expect(result).toEqual({
        name: 'Поддержка',
        username: '',
        avatarUrl: '/api/chat/bot-avatar',
      });
      expect(debug).toHaveBeenCalledWith(
        { projectId: 3 },
        'Project bot is not running, bot info fallback used'
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('should return the placeholder avatar when the project bot is not running', async () => {
      getProjectBot.mockReturnValue(null);

      const result = await getBotAvatar(3);

      expect(result.contentType).toBe('image/svg+xml');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        { projectId: 3 },
        'Project bot is not running, avatar placeholder used'
      );
      expect(warn).not.toHaveBeenCalled();
    });

    it('should not log the file address with the token when the download fails', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);
      mockFetch.mockRejectedValue(
        new TypeError(
          'fetch failed: https://api.telegram.org/file/bottest-bot-token/photos/file_0.jpg'
        )
      );

      const result = await getBotAvatar(1);

      expect(result.contentType).toBe('image/svg+xml');
      const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
      expect(logged).not.toContain('test-bot-token');
    });
  });

  describe('forgetProjectBotInfo', () => {
    it('should drop the info and avatar of one project and keep the others', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer),
      });
      await getBotInfo(1);
      await getBotAvatar(1);
      await getBotInfo(2);
      getProjectBot.mockReturnValue(null);

      forgetProjectBotInfo(1);

      expect(await getBotInfo(1)).toEqual({
        name: 'Поддержка',
        username: '',
        avatarUrl: '/api/chat/bot-avatar',
      });
      expect((await getBotAvatar(1)).contentType).toBe('image/svg+xml');
      expect((await getBotInfo(2)).username).toBe('support_bot');
    });
  });

  describe('clearBotInfoCache', () => {
    it('should clear both info and avatar cache', async () => {
      bot.api.getMe.mockResolvedValue(mockBotUser);
      bot.api.getUserProfilePhotos.mockResolvedValue(mockPhotos);
      bot.api.getFile.mockResolvedValue(mockFile);

      const mockImageData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      mockFetch.mockResolvedValue({
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: () => Promise.resolve(mockImageData.buffer),
      });

      await getBotInfo(1);
      await getBotAvatar(1);
      expect(bot.api.getMe).toHaveBeenCalledTimes(2); // Once for info, once for avatar

      clearBotInfoCache();

      await getBotInfo(1);
      await getBotAvatar(1);
      expect(bot.api.getMe).toHaveBeenCalledTimes(4); // Refreshed both
    });
  });
});
