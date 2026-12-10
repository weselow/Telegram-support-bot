import type { FastifyServerOptions } from 'fastify';
import { env } from '../config/env.js';

/**
 * Настройки Fastify, от которых зависит адрес клиента (request.ip). По нему
 * ограничивается частота запросов виджета и ссылок входа в админку, и его
 * показывает служебный бот при подтверждении входа. Поэтому доверяем только
 * своим прокси: TRUST_PROXY_HOPS звеньев с конца X-Forwarded-For. При
 * trustProxy: true Fastify взял бы самый левый адрес — тот, что прислал клиент.
 */
export function httpServerOptions(): FastifyServerOptions {
  return {
    logger: false, // We use our own logger
    trustProxy: env.TRUST_PROXY_HOPS,
  };
}
