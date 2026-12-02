import { ActionType } from '@prisma/client';
import { trace } from '@opentelemetry/api';
import { ageBucket, type AgingService } from './agingService.js';
import {
  actionEffectiveness,
  evaluateVehicle,
  median,
  MIN_EFFECTIVENESS_OUTCOMES,
  RULESET_VERSION,
  tierRank,
  type ActionFact,
  type BenchmarkSet,
  type VehicleInsight,
} from './insightsRules.js';
import type { InsightsConfig } from '../config/insights.js';
import { addDays, type LocalDate } from '../lib/dates.js';
import { NotFoundError } from '../lib/errors.js';
import type { Metrics } from '../observability/metrics.js';
import type { DealershipRepository, DealershipSettings } from '../repositories/dealershipRepository.js';
import type { BenchmarkRow, InsightsRepository } from '../repositories/insightsRepository.js';
import { LIVE_STATUSES, type VehicleRepository, type VehicleRow } from '../repositories/vehicleRepository.js';

const tracer = trace.getTracer('inventory-api');

/**
 * Application-side wrapper around the pure insight rules (§4.3): loads the inputs (benchmarks, action
 * history) in a constant number of queries per page, then evaluates each vehicle in memory.
 * Insights are computed at read time from current data, so they are never out of step with the
 * vehicle's age.
 */
export class InsightsService {
  constructor(
    private readonly deps: {
      vehicles: VehicleRepository;
      insights: InsightsRepository;
      dealerships: DealershipRepository;
      aging: AgingService;
      config: InsightsConfig;
      metrics?: Metrics;
    },
  ) {}

  /** Insight per vehicle id; only live (IN_STOCK / RESERVED) vehicles get one. */
  async enrich(dealership: DealershipSettings, today: LocalDate, rows: VehicleRow[]): Promise<Map<string, VehicleInsight>> {
    const live = rows.filter((r) => LIVE_STATUSES.includes(r.status));
    const result = new Map<string, VehicleInsight>();
    if (live.length === 0) return result;

    const [benchmarkRows, facts] = await Promise.all([
      this.deps.insights.benchmarksFor(live.map((r) => ({ make: r.make, model: r.model }))),
      this.deps.insights.actionFacts(
        live.map((r) => r.id),
        dealership.timezone,
      ),
    ]);
    const actionsByVehicle = new Map<string, ActionFact[]>();
    for (const f of facts) {
      const list = actionsByVehicle.get(f.vehicle_id) ?? [];
      list.push({ actionType: f.action_type, loggedOn: f.logged_on });
      actionsByVehicle.set(f.vehicle_id, list);
    }

    for (const r of live) {
      result.set(
        r.id,
        evaluateVehicle({
          vehicle: { make: r.make, model: r.model, daysInStock: r.daysInStock, listPrice: r.listPrice },
          actions: actionsByVehicle.get(r.id) ?? [],
          benchmarks: benchmarkSetFor(benchmarkRows, dealership.id, r.make, r.model, this.deps.config.minBenchmarkSample),
          costSettings: dealership,
          today,
          config: this.deps.config,
        }),
      );
    }
    return result;
  }

  recordShown(insights: Iterable<VehicleInsight>) {
    for (const i of insights) {
      if (i.recommendation) this.deps.metrics?.recommendationsShown.inc({ rule: i.recommendation.ruleId });
    }
  }

  /** I3 — prioritised attention queue: AT_RISK or worse, highest priority first. */
  async attentionQueue(dealershipId: string, limit: number) {
    return tracer.startActiveSpan('InsightsService.attentionQueue', async (span) => {
      try {
        const dealership = await this.requireDealership(dealershipId);
        const { today } = this.deps.aging.window(dealership.timezone);
        const cfg = this.deps.config;

        // Candidate pre-filter in SQL: a vehicle can only be AT_RISK if it is past the at-risk boundary or
        // past 1.5× the smallest trusted model median — anything younger cannot qualify.
        const minMedian = await this.deps.insights.minTrustedMedian(dealershipId, cfg.minBenchmarkSample);
        const earlyDays = minMedian ? Math.floor(cfg.earlyWarningMultiplier * minMedian) + 1 : cfg.atRiskFromDays;
        const minDays = Math.min(cfg.atRiskFromDays, earlyDays);
        const candidates = await this.deps.vehicles.listLiveStockedOnOrBefore(dealershipId, today, addDays(today, -minDays));

        const insights = await this.enrich(dealership, today, candidates);
        const items = candidates
          .map((v) => ({ vehicle: v, insight: insights.get(v.id)! }))
          .filter((x) => tierRank(x.insight.riskTier) >= tierRank('AT_RISK'))
          .sort(
            (a, b) =>
              b.insight.priorityScore - a.insight.priorityScore ||
              b.vehicle.daysInStock - a.vehicle.daysInStock ||
              a.vehicle.id.localeCompare(b.vehicle.id),
          );
        const page = items.slice(0, limit).map(({ vehicle, insight }) => ({
          vehicle,
          insight,
          isAging: this.deps.aging.isAging(vehicle.daysInStock),
          ageBucket: ageBucket(vehicle.daysInStock),
        }));
        this.recordShown(page.map((p) => p.insight));
        span.setAttributes({ 'dealership.id': dealershipId, 'candidates.count': candidates.length, 'result.count': page.length });
        return { items: page, totalNeedingAttention: items.length, today, dealership };
      } finally {
        span.end();
      }
    });
  }

  /** I5 — outcome per action type, plus per suggestion rule (feedback loop, §4.2). */
  async actionEffectiveness(dealershipId: string) {
    const dealership = await this.requireDealership(dealershipId);
    const outcomes = await this.deps.insights.actionOutcomes(dealershipId, dealership.timezone);
    const byActionType = actionEffectiveness(
      outcomes.map((o) => ({ actionType: o.action_type, daysToSale: o.days_to_sale })),
      Object.values(ActionType),
    );

    const ruleIds = [...new Set(outcomes.filter((o) => o.rule_id).map((o) => o.rule_id!))].sort();
    const byRule = ruleIds.map((ruleId) => {
      const ofRule = outcomes.filter((o) => o.rule_id === ruleId && o.source === 'SUGGESTED');
      const sold = ofRule.map((o) => o.days_to_sale).filter((d): d is number => d !== null);
      const sufficientData = sold.length >= MIN_EFFECTIVENESS_OUTCOMES;
      return {
        ruleId,
        actionsFromSuggestion: ofRule.length,
        soldAfterAction: sold.length,
        medianDaysToSale: sufficientData ? median(sold) : null,
        sufficientData,
      };
    });

    return {
      rulesetVersion: RULESET_VERSION,
      minimumOutcomes: MIN_EFFECTIVENESS_OUTCOMES,
      byActionType,
      byRule,
    };
  }

  private async requireDealership(id: string) {
    const d = await this.deps.dealerships.get(id);
    if (!d) throw new NotFoundError('Dealership');
    return d;
  }
}

/** Builds the benchmark set for one make/model from the fetched rows (local, group, fastest other branch). */
export function benchmarkSetFor(
  rows: BenchmarkRow[],
  dealershipId: string,
  make: string,
  model: string,
  minSample: number,
): BenchmarkSet {
  const set: BenchmarkSet = {};
  for (const r of rows) {
    if (r.make !== make || r.model !== model) continue;
    const b = { medianDaysToSell: r.medianDaysToSell, p75DaysToSell: r.p75DaysToSell, sampleSize: r.sampleSize };
    if (r.dealershipId === null) set.group = b;
    else if (r.dealershipId === dealershipId) set.local = b;
    else if (
      r.sampleSize >= minSample &&
      (!set.fastestOtherBranch || r.medianDaysToSell < set.fastestOtherBranch.medianDaysToSell)
    ) {
      set.fastestOtherBranch = { ...b, dealershipId: r.dealershipId, dealershipName: r.dealershipName ?? 'another branch' };
    }
  }
  return set;
}
