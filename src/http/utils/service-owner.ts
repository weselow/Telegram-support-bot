import type { FastifyReply, FastifyRequest } from 'fastify';
import { getAdminSession } from './admin-session.js';

/**
 * Хук preHandler разделов владельца сервиса (/api/admin/service/*); ставится
 * после requireAdminSession. Остальным раздел отвечает 404, как будто его нет:
 * скрытая ссылка в кабинете — не защита, решает каждый запрос.
 */
export async function requireServiceOwner(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (getAdminSession(request).role === 'service_owner') {
    return;
  }
  return reply.code(404).send({
    success: false,
    error: { code: 'NOT_FOUND', message: 'Not found' },
  });
}
