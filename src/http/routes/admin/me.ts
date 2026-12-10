import type { FastifyInstance } from 'fastify';
import { getAdminSession } from '../../utils/admin-session.js';

/**
 * GET /api/admin/me — кто вошёл: аккаунт и роль. Только за проверкой сессии;
 * открыт и для заявки — по статусу страница решает, показать ли экран заявки,
 * а по requestSite — форму заявки или «заявка отправлена»
 */
export function adminMeRoute(fastify: FastifyInstance): void {
  fastify.get('/api/admin/me', { config: { allowPending: true } }, async (request, reply) => {
    const { account, role } = getAdminSession(request);
    return reply.send({
      success: true,
      data: {
        account: {
          id: account.id,
          tgUserId: account.tgUserId?.toString() ?? null,
          tgUsername: account.tgUsername,
          name: account.name,
          status: account.status,
          lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
          requestSite: account.requestSite,
          requestNote: account.requestNote,
        },
        role,
      },
    });
  });
}
