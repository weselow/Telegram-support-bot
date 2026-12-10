import pino from 'pino';
import type { LoggerOptions } from 'pino';
import { env } from '../config/env.js';
import { serializeError } from './redact.js';

/**
 * Ошибки пишутся через свой сериализатор: из текста, стека и вложенных ошибок
 * вычищаются токены ботов (ошибки сети grammy несут адрес запроса с токеном).
 */
const serializers = { err: serializeError, error: serializeError };

const options: LoggerOptions =
  env.NODE_ENV === 'development'
    ? {
        level: env.LOG_LEVEL,
        serializers,
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        },
      }
    : {
        level: env.LOG_LEVEL,
        serializers,
      };

export const logger = pino(options);
