import type { FastifyInstance } from 'fastify';
import type { Db } from '../lib/prisma.js';
import type { Metrics } from '../observability/metrics.js';

/** Liveness, readiness and Prometheus metrics (§7.5). Kept at the root, outside the public /api prefix. */
export async function healthRoutes(app: FastifyInstance, opts: { db: Db; metrics: Metrics }) {
  app.get('/healthz', { schema: { hide: true }, logLevel: 'warn' }, async () => ({ status: 'ok' }));

  app.get('/readyz', { schema: { hide: true }, logLevel: 'warn' }, async (request, reply) => {
    try {
      await opts.db.$queryRaw`SELECT 1`;
      const pending = await opts.db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
      if ((pending[0]?.n ?? 0) > 0) throw new Error('migrations not fully applied');
      return { status: 'ready', checks: { database: 'ok', migrations: 'ok' } };
    } catch (err) {
      request.log.warn({ err }, 'readiness check failed');
      return reply.status(503).send({ status: 'not_ready', error: (err as Error).message });
    }
  });

  app.get('/metrics', { schema: { hide: true }, logLevel: 'warn' }, async (_request, reply) => {
    reply.header('content-type', opts.metrics.registry.contentType);
    return opts.metrics.registry.metrics();
  });
}
