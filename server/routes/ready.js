import { MESSAGES } from '../errors.js';

/**
 * `GET /ready` (контракт API) для проксі й агента деплою. Опитується часто,
 * тож рядки запиту Fastify (`info`) для нього вимкнено.
 * @param {import('fastify').FastifyInstance} app
 * @param {{ services: object, isShuttingDown: () => boolean }} options
 */
export async function readyRoutes(app, { services, isShuttingDown }) {
  app.get('/ready', { logLevel: 'warn' }, async (_request, reply) => {
    if (isShuttingDown() || !services.readiness.isReady()) {
      // Retry-After не ставиться (контракт).
      return reply
        .code(503)
        .type('application/json; charset=utf-8')
        .send({ error: MESSAGES.notReady });
    }
    reply.type('text/plain; charset=utf-8');
    return 'ready';
  });
}
