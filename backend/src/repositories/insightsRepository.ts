import type { ActionSource, ActionType } from '@prisma/client';
import type { Db } from '../lib/prisma.js';

export interface BenchmarkRow {
  dealershipId: string | null;
  dealershipName: string | null;
  make: string;
  model: string;
  medianDaysToSell: number;
  p75DaysToSell: number;
  sampleSize: number;
}

/** Read-side data the intelligence layer needs (§4.3): benchmarks, action history facts, outcomes. */
export class InsightsRepository {
  constructor(private readonly db: Db) {}

  /** All benchmark rows (every scope) for the given make/model pairs. A small lookup per page. */
  async benchmarksFor(pairs: { make: string; model: string }[]): Promise<BenchmarkRow[]> {
    if (pairs.length === 0) return [];
    const makes = [...new Set(pairs.map((p) => p.make))];
    const models = [...new Set(pairs.map((p) => p.model))];
    const rows = await this.db.$queryRaw<
      {
        dealership_id: string | null;
        dealership_name: string | null;
        make: string;
        model: string;
        median_days_to_sell: number;
        p75_days_to_sell: number;
        sample_size: number;
      }[]
    >`
      SELECT b.dealership_id, d.name AS dealership_name, b.make, b.model,
             b.median_days_to_sell, b.p75_days_to_sell, b.sample_size
      FROM model_benchmarks b
      LEFT JOIN dealerships d ON d.id = b.dealership_id
      WHERE b.make = ANY(${makes}::text[]) AND b.model = ANY(${models}::text[])`;
    const wanted = new Set(pairs.map((p) => `${p.make}\u0000${p.model}`));
    return rows
      .filter((r) => wanted.has(`${r.make}\u0000${r.model}`))
      .map((r) => ({
        dealershipId: r.dealership_id,
        dealershipName: r.dealership_name,
        make: r.make,
        model: r.model,
        medianDaysToSell: r.median_days_to_sell,
        p75DaysToSell: r.p75_days_to_sell,
        sampleSize: r.sample_size,
      }));
  }

  /** Smallest trustworthy median days-to-sell visible to a dealership (own or group scope). */
  async minTrustedMedian(dealershipId: string, minSample: number): Promise<number | null> {
    const rows = await this.db.$queryRaw<{ min: number | null }[]>`
      SELECT min(median_days_to_sell)::int AS min FROM model_benchmarks
      WHERE (dealership_id = ${dealershipId}::uuid OR dealership_id IS NULL) AND sample_size >= ${minSample}`;
    return rows[0]?.min ?? null;
  }

  /** Action facts for a set of vehicles, with the action's dealership-local date. */
  async actionFacts(vehicleIds: string[], timeZone: string) {
    if (vehicleIds.length === 0) return [];
    return this.db.$queryRaw<{ vehicle_id: string; action_type: ActionType; logged_on: string }[]>`
      SELECT a.vehicle_id, a.action_type, to_char((a.created_at AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS logged_on
      FROM vehicle_actions a
      WHERE a.vehicle_id = ANY(${vehicleIds}::uuid[])`;
  }

  /**
   * I5 — every action logged at this dealership with its outcome: days from the action (local date) to
   * the sale, or null if the vehicle is still unsold.
   */
  async actionOutcomes(dealershipId: string, timeZone: string) {
    return this.db.$queryRaw<
      { action_type: ActionType; source: ActionSource; rule_id: string | null; days_to_sale: number | null }[]
    >`
      SELECT a.action_type, a.source, a.rule_id,
             CASE WHEN v.status = 'SOLD' AND v.sold_at IS NOT NULL
                       AND v.sold_at >= (a.created_at AT TIME ZONE ${timeZone})::date
                  THEN (v.sold_at - (a.created_at AT TIME ZONE ${timeZone})::date)::int
             END AS days_to_sale
      FROM vehicle_actions a
      JOIN vehicles v ON v.id = a.vehicle_id
      WHERE v.dealership_id = ${dealershipId}::uuid`;
  }
}
