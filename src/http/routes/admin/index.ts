import type { FastifyInstance } from 'fastify';
import { requireAdminSession } from '../../utils/admin-session.js';
import { adminAuthRoutes } from './auth.js';
import { adminMeRoute } from './me.js';
import { adminProjectRoutes } from './projects.js';

/**
 * Все маршруты админки (/api/admin/*). Вход и выход открыты; остальное — в
 * закрытой части, где каждый запрос проходит requireAdminSession. Новый
 * маршрут, которому нужен вошедший владелец, регистрируется в signedIn; заявку
 * (PENDING) он пустит, только если объявит config: { allowPending: true }.
 */
export async function adminRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.decorateRequest('adminSession', null);
  // Ответы админки личные: ни браузер, ни прокси их не хранят. Хук действует
  // только внутри этого модуля маршрутов
  fastify.addHook('onSend', async (_request, reply) => {
    void reply.header('cache-control', 'no-store');
  });
  adminAuthRoutes(fastify);
  await fastify.register(function signedIn(scope: FastifyInstance) {
    scope.addHook('preHandler', requireAdminSession);
    adminMeRoute(scope);
    void scope.register(adminProjectRoutes);
  });
}
