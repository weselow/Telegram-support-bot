import type { FastifyInstance } from 'fastify';
import { requireAdminSession } from '../../utils/admin-session.js';
import { requireServiceOwner } from '../../utils/service-owner.js';
import { adminAuthRoutes } from './auth.js';
import { adminApplicationRoute, adminServiceRoutes } from './invites.js';
import { adminMeRoute } from './me.js';
import { adminProjectRoutes } from './projects.js';
import { adminServiceSettingsRoutes } from './service-settings.js';

/**
 * Все маршруты админки (/api/admin/*). Вход и выход открыты; остальное — в
 * закрытой части, где каждый запрос проходит requireAdminSession. Новый
 * маршрут, которому нужен вошедший владелец, регистрируется в signedIn; заявку
 * (PENDING) он пустит, только если объявит config: { allowPending: true }.
 * Разделы владельца сервиса (/api/admin/service/*) — в своей области внутри
 * закрытой части: за requireAdminSession ещё requireServiceOwner.
 */
export async function adminRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.decorateRequest('adminSession', null);
  // Ответы админки личные: ни браузер, ни прокси их не хранят. Хук действует
  // только внутри этого модуля маршрутов
  fastify.addHook('onSend', async (_request, reply) => {
    void reply.header('cache-control', 'no-store');
  });
  adminAuthRoutes(fastify);
  await fastify.register(async function signedIn(scope: FastifyInstance) {
    scope.addHook('preHandler', requireAdminSession);
    adminMeRoute(scope);
    adminApplicationRoute(scope);
    void scope.register(adminProjectRoutes);
    await scope.register(function serviceOwnerOnly(service: FastifyInstance) {
      service.addHook('preHandler', requireServiceOwner);
      adminServiceRoutes(service);
      adminServiceSettingsRoutes(service);
    });
  });
}
