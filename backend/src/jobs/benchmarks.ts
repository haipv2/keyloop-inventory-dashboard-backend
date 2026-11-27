import type { Db } from '../lib/prisma.js';
import { addDays, type LocalDate } from '../lib/dates.js';

/**
 * Benchmark job (§4.3, nightly). Recomputes median / p75 days-to-sell per make/model from vehicles sold in
 * the last 12 months, both per dealership and group-wide (`dealership_id IS NULL`, via GROUPING SETS).
 * Runs as a full replace inside one transaction, so readers never see a half-written table.
 */
export async function computeBenchmarks(db: Db, opts: { today: LocalDate; now?: Date; windowDays?: number }) {
  const since = addDays(opts.today, -(opts.windowDays ?? 365));
  const computedAt = opts.now ?? new Date();
  const started = Date.now();
  const inserted = await db.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM model_benchmarks`;
    return tx.$executeRaw`
      INSERT INTO model_benchmarks
        (id, dealership_id, make, model, median_days_to_sell, p75_days_to_sell, sample_size, computed_at)
      SELECT gen_random_uuid(), dealership_id, make, model,
             round(percentile_cont(0.5)  WITHIN GROUP (ORDER BY sold_at - stocked_at))::int,
             round(percentile_cont(0.75) WITHIN GROUP (ORDER BY sold_at - stocked_at))::int,
             count(*)::int,
             ${computedAt}
      FROM vehicles
      WHERE status = 'SOLD' AND sold_at IS NOT NULL AND sold_at >= ${since}::date
      GROUP BY GROUPING SETS ((dealership_id, make, model), (make, model))`;
  });
  return { rows: inserted, since, durationMs: Date.now() - started };
}
