import type { FastifyBaseLogger } from 'fastify';
import type { AgingService } from '../services/agingService.js';
import type { Db } from '../lib/prisma.js';
import type { Metrics } from './metrics.js';

/**
 * Refreshes the business gauges (§7.2) with ONE lightweight aggregate query on a timer — never on scrape —
 * so Prometheus scraping can never put load on the database.
 */
export async function refreshBusinessMetrics(db: Db, aging: AgingService, metrics: Metrics) {
  const dealerships = await db.dealership.findMany({ select: { id: true, code: true, timezone: true, lastSyncedAt: true } });
  for (const d of dealerships) {
    const { agingCutoff } = aging.window(d.timezone);
    const rows = await db.$queryRaw<{ aging: number; fresh: number; aging_no_action: number }[]>`
      SELECT count(*) FILTER (WHERE stocked_at < ${agingCutoff}::date)::int AS aging,
             count(*) FILTER (WHERE stocked_at >= ${agingCutoff}::date)::int AS fresh,
             count(*) FILTER (WHERE stocked_at < ${agingCutoff}::date AND latest_action_id IS NULL)::int AS aging_no_action
      FROM vehicles
      WHERE dealership_id = ${d.id}::uuid AND status IN ('IN_STOCK', 'RESERVED')`;
    const r = rows[0] ?? { aging: 0, fresh: 0, aging_no_action: 0 };
    metrics.inventoryVehicles.set({ dealership: d.code, aging: 'true' }, r.aging);
    metrics.inventoryVehicles.set({ dealership: d.code, aging: 'false' }, r.fresh);
    metrics.agingWithoutAction.set({ dealership: d.code }, r.aging_no_action);
    if (d.lastSyncedAt) metrics.importLastSuccess.set({ dealership: d.code }, Math.floor(d.lastSyncedAt.getTime() / 1000));
  }
}

export function startBusinessMetrics(opts: {
  db: Db;
  aging: AgingService;
  metrics: Metrics;
  intervalSeconds: number;
  logger: FastifyBaseLogger;
}): () => void {
  if (opts.intervalSeconds <= 0) return () => undefined;
  const run = () =>
    refreshBusinessMetrics(opts.db, opts.aging, opts.metrics).catch((err: unknown) =>
      opts.logger.warn({ err }, 'business metrics refresh failed'),
    );
  void run();
  const timer = setInterval(run, opts.intervalSeconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
