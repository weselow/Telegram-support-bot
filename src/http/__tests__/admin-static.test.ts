import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { adminStaticRoutes } = await import('../admin-static.js');
const { logger } = await import('../../utils/logger.js');

const INDEX = '<!doctype html><div id="root"></div>';
const SCRIPT = 'console.log(1)';
const SECRET = 'outside-the-build-folder';

describe('admin-static', () => {
  let base: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'admin-static-'));
    const root = join(base, 'admin');
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'index.html'), INDEX);
    writeFileSync(join(root, 'assets', 'index-abc123.js'), SCRIPT);
    writeFileSync(join(root, 'favicon.svg'), '<svg/>');
    writeFileSync(join(base, 'secret.txt'), SECRET);

    app = Fastify();
    app.get('/api/admin/me', async () => ({ success: true, data: null }));
    await app.register(adminStaticRoutes, { root });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(base, { recursive: true, force: true });
  });

  describe('adminStaticRoutes', () => {
    it('should serve index.html at /admin/ without long caching', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin/' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe(INDEX);
    });

    it('should serve index.html for an application address without a file', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin/projects/5/settings/site' });

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(INDEX);
      expect(response.headers['cache-control']).toBe('no-cache');
    });

    it('should serve a hashed asset as immutable for a year', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin/assets/index-abc123.js' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('javascript');
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(response.body).toBe(SCRIPT);
    });

    it('should answer 404 for a missing asset instead of index.html', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin/assets/index-old.js' });

      expect(response.statusCode).toBe(404);
      expect(response.body).not.toBe(INDEX);
    });

    it('should serve other files without long caching', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin/favicon.svg' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-cache');
    });

    it('should redirect /admin to /admin/', async () => {
      const response = await app.inject({ method: 'GET', url: '/admin' });

      expect(response.statusCode).toBe(301);
      expect(response.headers.location).toBe('/admin/');
    });

    it.each([
      '/admin/..%2Fsecret.txt',
      '/admin/%2e%2e%2fsecret.txt',
      '/admin/%2e%2e/secret.txt',
      '/admin/..%5csecret.txt',
      '/admin/%252e%252e%252fsecret.txt',
      '/admin/assets/..%2f..%2fsecret.txt',
    ])('should not serve files outside the build folder for %s', async (url) => {
      const response = await app.inject({ method: 'GET', url });

      expect(response.body).not.toContain(SECRET);
      expect([200, 404]).toContain(response.statusCode);
      if (response.statusCode === 200) {
        expect(response.body).toBe(INDEX);
      }
    });

    it.each(['/admin/', '/admin/projects', '/admin/assets/index-abc123.js', '/admin'])(
      'should send protective headers on %s',
      async (url) => {
        const response = await app.inject({ method: 'GET', url });

        expect(response.headers['content-security-policy']).toBe(
          "default-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"
        );
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.headers['referrer-policy']).toBe('same-origin');
      }
    );

    it('should leave /api/admin responses alone', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/admin/me' });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-security-policy']).toBeUndefined();
      expect(response.headers['referrer-policy']).toBeUndefined();
    });

    it('should warn when the build folder has no index.html', async () => {
      const empty = Fastify();
      await empty.register(adminStaticRoutes, { root: join(base, 'missing') });
      await empty.ready();

      const response = await empty.inject({ method: 'GET', url: '/admin/' });

      expect(response.statusCode).toBe(404);
      expect(logger.warn).toHaveBeenCalledWith(
        { root: expect.stringContaining('missing') as unknown },
        'Admin panel build not found, /admin/ will answer 404'
      );
      await empty.close();
    });
  });
});
