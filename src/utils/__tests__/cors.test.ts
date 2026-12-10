import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock env module before importing cors
vi.mock('../../config/env.js', () => ({
  env: {
    SUPPORT_DOMAIN: 'chat.clientsite.test',
    NODE_ENV: 'production',
  },
}));

import {
  getBaseDomain,
  isOriginAllowed,
  getConfiguredBaseDomain,
  isOriginAllowedForProject,
  isOriginCheckEnabled,
} from '../cors.js';

describe('cors', () => {
  describe('getBaseDomain', () => {
    it('should extract base domain from subdomain', () => {
      expect(getBaseDomain('chat.clientsite.test')).toBe('clientsite.test');
    });

    it('should extract base domain from multiple subdomains', () => {
      expect(getBaseDomain('api.staging.example.com')).toBe('example.com');
    });

    it('should return same domain if already base', () => {
      expect(getBaseDomain('clientsite.test')).toBe('clientsite.test');
    });

    it('should handle localhost', () => {
      expect(getBaseDomain('localhost')).toBe('localhost');
    });

    it('should strip port from hostname', () => {
      expect(getBaseDomain('localhost:3000')).toBe('localhost');
      expect(getBaseDomain('chat.clientsite.test:443')).toBe('clientsite.test');
    });

    it('should handle www subdomain', () => {
      expect(getBaseDomain('www.clientsite.test')).toBe('clientsite.test');
    });
  });

  describe('isOriginAllowed', () => {
    const baseDomain = 'clientsite.test';

    it('should allow exact domain match', () => {
      expect(isOriginAllowed('https://clientsite.test', baseDomain)).toBe(true);
    });

    it('should allow www subdomain', () => {
      expect(isOriginAllowed('https://www.clientsite.test', baseDomain)).toBe(true);
    });

    it('should allow any subdomain', () => {
      expect(isOriginAllowed('https://chat.clientsite.test', baseDomain)).toBe(true);
      expect(isOriginAllowed('https://staging.clientsite.test', baseDomain)).toBe(true);
      expect(isOriginAllowed('https://api.chat.clientsite.test', baseDomain)).toBe(true);
    });

    it('should reject different domain', () => {
      expect(isOriginAllowed('https://evil.com', baseDomain)).toBe(false);
      expect(isOriginAllowed('https://clientsite.example', baseDomain)).toBe(false);
    });

    it('should reject domain suffix attacks', () => {
      // evilclientsite.test should NOT match clientsite.test
      expect(isOriginAllowed('https://evilclientsite.test', baseDomain)).toBe(false);
    });

    it('should reject undefined origin', () => {
      expect(isOriginAllowed(undefined, baseDomain)).toBe(false);
    });

    it('should reject empty origin', () => {
      expect(isOriginAllowed('', baseDomain)).toBe(false);
    });

    it('should reject invalid URL', () => {
      expect(isOriginAllowed('not-a-url', baseDomain)).toBe(false);
    });

    it('should reject empty base domain', () => {
      expect(isOriginAllowed('https://clientsite.test', '')).toBe(false);
    });
  });

  describe('isOriginAllowed with localhost in development', () => {
    beforeEach(() => {
      vi.resetModules();
    });

    afterEach(() => {
      vi.resetModules();
    });

    it('should allow localhost in development mode', async () => {
      vi.doMock('../../config/env.js', () => ({
        env: {
          SUPPORT_DOMAIN: 'chat.clientsite.test',
          NODE_ENV: 'development',
        },
      }));

      const { isOriginAllowed: isOriginAllowedDev } = await import('../cors.js');
      expect(isOriginAllowedDev('http://localhost:3000', 'clientsite.test')).toBe(true);
      expect(isOriginAllowedDev('http://localhost:5173', 'clientsite.test')).toBe(true);
    });

    it('should reject localhost in production mode', async () => {
      vi.doMock('../../config/env.js', () => ({
        env: {
          SUPPORT_DOMAIN: 'chat.clientsite.test',
          NODE_ENV: 'production',
        },
      }));

      const { isOriginAllowed: isOriginAllowedProd } = await import('../cors.js');
      expect(isOriginAllowedProd('http://localhost:3000', 'clientsite.test')).toBe(false);
    });
  });

  describe('getConfiguredBaseDomain', () => {
    it('should return base domain from SUPPORT_DOMAIN', () => {
      // SUPPORT_DOMAIN is mocked as 'chat.clientsite.test'
      expect(getConfiguredBaseDomain()).toBe('clientsite.test');
    });
  });

  describe('isOriginAllowedForProject', () => {
    const CLOSED = { allowAnyOrigin: false, domains: [] };
    const SHOP = { allowAnyOrigin: false, domains: ['shop.test', 'xn----1-eddldb4czbcgk3p.xn--p1ai'] };
    const OPEN = { allowAnyOrigin: true, domains: [] };

    it('should allow a domain of the project and its subdomains', () => {
      expect(isOriginAllowedForProject('https://shop.test', SHOP)).toBe(true);
      expect(isOriginAllowedForProject('https://www.shop.test', SHOP)).toBe(true);
      expect(isOriginAllowedForProject('https://xn----1-eddldb4czbcgk3p.xn--p1ai', SHOP)).toBe(true);
    });

    it('should not allow the parent domain or a look-alike of a project domain', () => {
      const sub = { allowAnyOrigin: false, domains: ['shop.example.com'] };

      expect(isOriginAllowedForProject('https://example.com', sub)).toBe(false);
      expect(isOriginAllowedForProject('https://evilshop.test', SHOP)).toBe(false);
    });

    it('should reject a domain of another project', () => {
      expect(isOriginAllowedForProject('https://other.test', SHOP)).toBe(false);
    });

    it('should allow the service domain for any project, even without domains', () => {
      expect(isOriginAllowedForProject('https://clientsite.test', CLOSED)).toBe(true);
      expect(isOriginAllowedForProject('https://admin.clientsite.test', SHOP)).toBe(true);
    });

    it('should reject a request without an origin', () => {
      expect(isOriginAllowedForProject(undefined, SHOP)).toBe(false);
      expect(isOriginAllowedForProject(undefined, OPEN)).toBe(false);
    });

    it('should allow any http(s) site when the project allows any origin', () => {
      expect(isOriginAllowedForProject('https://anything.example', OPEN)).toBe(true);
      expect(isOriginAllowedForProject('http://192.168.1.10:8080', OPEN)).toBe(true);
    });

    it('should reject origins that are not web sites even when any origin is allowed', () => {
      expect(isOriginAllowedForProject('file://', OPEN)).toBe(false);
      expect(isOriginAllowedForProject('chrome-extension://abcdef', OPEN)).toBe(false);
      expect(isOriginAllowedForProject('null', OPEN)).toBe(false);
    });
  });

  describe('isOriginCheckEnabled', () => {
    it('should be on whenever SUPPORT_DOMAIN is set', () => {
      expect(isOriginCheckEnabled({ allowAnyOrigin: false, domains: [] })).toBe(true);
    });
  });

  describe('without SUPPORT_DOMAIN', () => {
    beforeEach(() => {
      vi.resetModules();
    });

    afterEach(() => {
      vi.resetModules();
    });

    async function loadWithoutSupportDomain() {
      vi.doMock('../../config/env.js', () => ({
        env: { SUPPORT_DOMAIN: undefined, NODE_ENV: 'production' },
      }));
      return import('../cors.js');
    }

    it('should allow only the project domains', async () => {
      const cors = await loadWithoutSupportDomain();
      const project = { allowAnyOrigin: false, domains: ['shop.test'] };

      expect(cors.isOriginAllowedForProject('https://shop.test', project)).toBe(true);
      expect(cors.isOriginAllowedForProject('https://clientsite.test', project)).toBe(false);
    });

    it('should turn the check off only when there is nothing to compare against', async () => {
      const cors = await loadWithoutSupportDomain();

      expect(cors.isOriginCheckEnabled({ allowAnyOrigin: false, domains: [] })).toBe(false);
      expect(cors.isOriginCheckEnabled({ allowAnyOrigin: false, domains: ['shop.test'] })).toBe(true);
      expect(cors.isOriginCheckEnabled({ allowAnyOrigin: true, domains: [] })).toBe(true);
    });

    it('should allow a cyrillic SUPPORT_DOMAIN by its ascii origin', async () => {
      vi.doMock('../../config/env.js', () => ({
        env: { SUPPORT_DOMAIN: 'чат.сервер-для-1с.рф', NODE_ENV: 'production' },
      }));
      const cors = await import('../cors.js');

      expect(
        cors.isOriginAllowedForProject('https://xn----1-eddldb4czbcgk3p.xn--p1ai', {
          allowAnyOrigin: false,
          domains: [],
        })
      ).toBe(true);
    });
  });
});
