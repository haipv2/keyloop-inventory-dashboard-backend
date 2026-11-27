import { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { Metrics } from '../observability/metrics.js';

const SLOW_QUERY_MS = 200;

/**
 * Creates the Prisma client. Query events feed the `db_query_duration_seconds` histogram and a
 * `warn` log for slow queries (> 200 ms, §7.1). Pool size is controlled by `connection_limit`
 * in DATABASE_URL.
 */
export function createPrisma(databaseUrl: string, opts: { metrics?: Metrics; logger?: () => FastifyBaseLogger | undefined } = {}) {
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl,
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'event', level: 'warn' },
      { emit: 'event', level: 'error' },
    ],
  });

  prisma.$on('query', (e) => {
    const operation = /^\s*(\w+)/.exec(e.query)?.[1]?.toUpperCase() ?? 'OTHER';
    opts.metrics?.dbQueryDuration.observe({ operation }, e.duration / 1000);
    if (e.duration > SLOW_QUERY_MS) {
      // Never log parameters: they can contain user input.
      opts.logger?.()?.warn({ durationMs: e.duration, operation, query: e.query.slice(0, 500) }, 'slow query');
    }
  });
  prisma.$on('warn', (e) => opts.logger?.()?.warn({ prisma: e.message }, 'prisma warning'));
  prisma.$on('error', (e) => opts.logger?.()?.error({ prisma: e.message }, 'prisma error'));

  return prisma;
}

export type Db = PrismaClient;
