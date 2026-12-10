import { describe, it, expect, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

const { env } = vi.hoisted(() => ({ env: { TRUST_PROXY_HOPS: 1 } }));

vi.mock('../../config/env.js', () => ({ env }));

import { httpServerOptions } from '../server-options.js';

describe('server-options', () => {
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  async function clientIp(forwardedFor: string | undefined): Promise<string> {
    app = Fastify(httpServerOptions());
    app.get('/ip', async (request) => ({ ip: request.ip }));
    const response = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '10.0.0.5',
      headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor },
    });
    return response.json<{ ip: string }>().ip;
  }

  describe('httpServerOptions', () => {
    it('should take the address added by our proxy, not the one the client sent', async () => {
      env.TRUST_PROXY_HOPS = 1;

      expect(await clientIp('203.0.113.7, 198.51.100.9')).toBe('198.51.100.9');
    });

    it('should count as many proxies as TRUST_PROXY_HOPS says', async () => {
      env.TRUST_PROXY_HOPS = 2;

      expect(await clientIp('203.0.113.7, 198.51.100.9, 192.0.2.1')).toBe('198.51.100.9');
    });

    it('should ignore the header when no proxy is trusted', async () => {
      env.TRUST_PROXY_HOPS = 0;

      expect(await clientIp('203.0.113.7')).toBe('10.0.0.5');
    });
  });
});
