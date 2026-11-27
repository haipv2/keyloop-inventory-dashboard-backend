import type { ActionType } from '@prisma/client';
import { daysBetween, type LocalDate } from '../lib/dates.js';

/**
 * InsightsService (§4) — a PURE domain module: no I/O, no clock, no database.
 * Inputs are the vehicle facts, its action history, the model benchmarks and "today";
 * every function is deterministic, so each rule is unit-tested with fixed data.
 *
 * Principles (§4): explainable (every flag/score/suggestion carries its reasons), advisory only
 * (nothing here changes data), grounded in the dealership's own sales history.
 */

export const RISK_TIERS = ['FRESH', 'WATCH', 'AT_RISK', 'AGING', 'CRITICAL'] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export const RULESET_VERSION = '2026.11.1';

export interface PriorityWeights {
  age: number;
  holdingCost: number;
  noAction: number;
  staleAction: number;
}

export interface InsightsConfig {
  agingThresholdDays: number;
  /** Tier lower bounds (days in stock, inclusive). */
  watchFromDays: number;
  atRiskFromDays: number;
  /** Above this many days a vehicle is CRITICAL. */
  criticalAfterDays: number;
  /** I1 early warning: promote to AT_RISK once days > multiplier × model median days-to-sell. */
  earlyWarningMultiplier: number;
  /** A benchmark needs at least this many sales to be trusted (§4.3). */
  minBenchmarkSample: number;
  /** An action older than this without a sale is "stale" (I3). */
  staleActionDays: number;
  /** RULE-1: auction after this many days … */
  auctionAfterDays: number;
  /** … when a price reduction was logged at least this many days ago. */
  auctionAfterReductionDays: number;
  /** RULE-2: another branch must sell the model at most this fraction of our median (0.7 = ≥30 % faster). */
  transferMaxRatio: number;
  /** Holding cost at which the holding-cost priority component saturates. */
  holdingCostCap: number;
  /** Holding cost above which the "High holding cost" reason chip is shown. */
  highHoldingCost: number;
  weights: PriorityWeights;
}

export function defaultInsightsConfig(agingThresholdDays = 90): InsightsConfig {
  return {
    agingThresholdDays,
    watchFromDays: 31,
    atRiskFromDays: 61,
    criticalAfterDays: 120,
    earlyWarningMultiplier: 1.5,
    minBenchmarkSample: 5,
    staleActionDays: 14,
    auctionAfterDays: 120,
    auctionAfterReductionDays: 14,
    transferMaxRatio: 0.7,
    holdingCostCap: 3000,
    highHoldingCost: 1500,
    weights: { age: 40, holdingCost: 25, noAction: 20, staleAction: 15 },
  };
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

export interface VehicleFacts {
  make: string;
  model: string;
  daysInStock: number;
  listPrice: number;
}

export interface ActionFact {
  actionType: ActionType;
  /** Dealership-local date the action was logged. */
  loggedOn: LocalDate;
}

export interface Benchmark {
  medianDaysToSell: number;
  p75DaysToSell: number;
  sampleSize: number;
}

export interface BranchBenchmark extends Benchmark {
  dealershipId: string;
  dealershipName: string;
}

export interface BenchmarkSet {
  /** This dealership's figure for the make/model. */
  local?: Benchmark;
  /** Group-wide figure for the make/model. */
  group?: Benchmark;
  /** Fastest-selling *other* dealership in the group for the make/model. */
  fastestOtherBranch?: BranchBenchmark;
}

export interface HoldingCostSettings {
  floorplanRatePct: number;
  dailyOverhead: number;
  currency: string;
}

// ---------------------------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------------------------

export interface ResolvedBenchmark extends Benchmark {
  scope: 'DEALERSHIP' | 'GROUP';
}

export interface HoldingCost {
  daily: number;
  total: number;
  currency: string;
}

export type ReasonCode =
  | 'CRITICAL_AGE'
  | 'AGING_NO_PLAN'
  | 'AT_RISK_NO_PLAN'
  | 'STALE_PLAN'
  | 'HIGH_HOLDING_COST'
  | 'SLOWER_THAN_MODEL';

export interface Reason {
  code: ReasonCode;
  label: string;
}

export interface Recommendation {
  actionType: ActionType;
  ruleId: string;
  rulesetVersion: string;
  reasons: string[];
}

export interface VehicleInsight {
  riskTier: RiskTier;
  holdingCost: HoldingCost;
  priorityScore: number;
  reasons: Reason[];
  recommendation: Recommendation | null;
  benchmark: ResolvedBenchmark | null;
}

// ---------------------------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------------------------

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const round2 = (x: number) => Math.round(x * 100) / 100;
const ratio1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

/** §4.3: dealership figure if it has enough sales, else the group figure, else nothing. */
export function resolveBenchmark(set: BenchmarkSet, cfg: InsightsConfig): ResolvedBenchmark | null {
  if (set.local && set.local.sampleSize >= cfg.minBenchmarkSample) return { ...set.local, scope: 'DEALERSHIP' };
  if (set.group && set.group.sampleSize >= cfg.minBenchmarkSample) return { ...set.group, scope: 'GROUP' };
  return null;
}

/** I1 — risk tiers with early warning against the model benchmark. */
export function riskTier(daysInStock: number, benchmark: ResolvedBenchmark | null, cfg: InsightsConfig): RiskTier {
  let tier: RiskTier;
  if (daysInStock > cfg.criticalAfterDays) tier = 'CRITICAL';
  else if (daysInStock > cfg.agingThresholdDays) tier = 'AGING';
  else if (daysInStock >= cfg.atRiskFromDays) tier = 'AT_RISK';
  else if (daysInStock >= cfg.watchFromDays) tier = 'WATCH';
  else tier = 'FRESH';

  if (
    (tier === 'FRESH' || tier === 'WATCH') &&
    benchmark &&
    benchmark.medianDaysToSell > 0 &&
    daysInStock > cfg.earlyWarningMultiplier * benchmark.medianDaysToSell
  ) {
    tier = 'AT_RISK';
  }
  return tier;
}

export function tierRank(tier: RiskTier): number {
  return RISK_TIERS.indexOf(tier);
}

/** I2 — holding cost = days × (price × floor-plan rate / 365 + daily overhead). */
export function holdingCost(daysInStock: number, listPrice: number, settings: HoldingCostSettings): HoldingCost {
  const daily = (listPrice * settings.floorplanRatePct) / 100 / 365 + settings.dailyOverhead;
  return { daily: round2(daily), total: round2(daily * daysInStock), currency: settings.currency };
}

interface HistorySummary {
  hasAnyAction: boolean;
  latestActionDaysAgo: number | null;
  latestPriceReductionDaysAgo: number | null;
}

function summariseHistory(actions: ActionFact[], today: LocalDate): HistorySummary {
  let latest: number | null = null;
  let latestReduction: number | null = null;
  for (const a of actions) {
    const ago = Math.max(0, daysBetween(a.loggedOn, today));
    if (latest === null || ago < latest) latest = ago;
    if (a.actionType === 'PRICE_REDUCTION_PLANNED' && (latestReduction === null || ago < latestReduction)) {
      latestReduction = ago;
    }
  }
  return { hasAnyAction: actions.length > 0, latestActionDaysAgo: latest, latestPriceReductionDaysAgo: latestReduction };
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${Math.round(amount)} ${currency}`;
  }
}

/** I3 — priority score 0–100: weighted sum of age, holding cost, no plan, stale plan. */
export function priorityScore(
  vehicle: VehicleFacts,
  tier: RiskTier,
  cost: HoldingCost,
  history: HistorySummary,
  cfg: InsightsConfig,
): number {
  const w = cfg.weights;
  const needsPlan = tierRank(tier) >= tierRank('AT_RISK');
  const age = clamp01(vehicle.daysInStock / (2 * cfg.agingThresholdDays)) * w.age;
  const costPart = clamp01(cost.total / cfg.holdingCostCap) * w.holdingCost;
  const noAction = needsPlan && !history.hasAnyAction ? w.noAction : 0;
  const stale =
    needsPlan && history.latestActionDaysAgo !== null && history.latestActionDaysAgo >= cfg.staleActionDays
      ? w.staleAction
      : 0;
  const total = w.age + w.holdingCost + w.noAction + w.staleAction;
  return Math.round(((age + costPart + noAction + stale) / total) * 100);
}

function reasonChips(
  vehicle: VehicleFacts,
  tier: RiskTier,
  cost: HoldingCost,
  history: HistorySummary,
  benchmark: ResolvedBenchmark | null,
  cfg: InsightsConfig,
): Reason[] {
  const reasons: Reason[] = [];
  const isAging = tier === 'AGING' || tier === 'CRITICAL';
  if (tier === 'CRITICAL') {
    reasons.push({ code: 'CRITICAL_AGE', label: `Over ${cfg.criticalAfterDays} days in stock` });
  }
  if (isAging && !history.hasAnyAction) reasons.push({ code: 'AGING_NO_PLAN', label: 'Aging, no plan' });
  if (tier === 'AT_RISK' && !history.hasAnyAction) reasons.push({ code: 'AT_RISK_NO_PLAN', label: 'At risk, no plan' });
  if (
    tierRank(tier) >= tierRank('AT_RISK') &&
    history.latestActionDaysAgo !== null &&
    history.latestActionDaysAgo >= cfg.staleActionDays
  ) {
    reasons.push({
      code: 'STALE_PLAN',
      label: `Plan logged ${history.latestActionDaysAgo} days ago, still unsold`,
    });
  }
  if (cost.total >= cfg.highHoldingCost) {
    reasons.push({ code: 'HIGH_HOLDING_COST', label: `High holding cost (${formatMoney(cost.total, cost.currency)})` });
  }
  if (benchmark && benchmark.medianDaysToSell > 0 && vehicle.daysInStock > cfg.earlyWarningMultiplier * benchmark.medianDaysToSell) {
    reasons.push({
      code: 'SLOWER_THAN_MODEL',
      label: `${ratio1(vehicle.daysInStock / benchmark.medianDaysToSell)}× this model's usual time to sell`,
    });
  }
  return reasons;
}

/**
 * I4 — versioned, explainable recommendation rules (§4.2). Evaluated in order; first match wins.
 * Only vehicles that are AT_RISK or worse receive a suggestion.
 */
export function recommend(
  vehicle: VehicleFacts,
  tier: RiskTier,
  history: HistorySummary,
  benchmarks: BenchmarkSet,
  resolved: ResolvedBenchmark | null,
  cfg: InsightsConfig,
): Recommendation | null {
  const days = vehicle.daysInStock;
  const isAging = days > cfg.agingThresholdDays;
  const make = (actionType: ActionType, ruleId: string, reasons: string[]): Recommendation => ({
    actionType,
    ruleId,
    rulesetVersion: RULESET_VERSION,
    reasons,
  });
  const vsModel =
    resolved && resolved.medianDaysToSell > 0
      ? `${ratio1(days / resolved.medianDaysToSell)}× this model's usual time to sell (${resolved.medianDaysToSell} days)`
      : null;

  // Plan in progress: the manager logged an action less than `staleActionDays` ago — give that decision
  // time to work instead of nagging with a new suggestion. The vehicle still shows in the attention queue.
  if (history.latestActionDaysAgo !== null && history.latestActionDaysAgo < cfg.staleActionDays) {
    return null;
  }

  // RULE-1: > 120 days AND a price reduction was logged ≥ 14 days ago AND still unsold.
  if (
    days > cfg.auctionAfterDays &&
    history.latestPriceReductionDaysAgo !== null &&
    history.latestPriceReductionDaysAgo >= cfg.auctionAfterReductionDays
  ) {
    return make('SEND_TO_AUCTION', 'RULE-1', [
      `Already reduced ${history.latestPriceReductionDaysAgo} days ago; still unsold at ${days} days`,
    ]);
  }

  // RULE-2: aging AND the same make/model sells ≥ 30 % faster at another dealership in the group.
  const local = benchmarks.local;
  const other = benchmarks.fastestOtherBranch;
  if (
    isAging &&
    local &&
    other &&
    local.sampleSize >= cfg.minBenchmarkSample &&
    other.sampleSize >= cfg.minBenchmarkSample &&
    other.medianDaysToSell <= cfg.transferMaxRatio * local.medianDaysToSell
  ) {
    return make('TRANSFER_TO_BRANCH', 'RULE-2', [
      `Sells in ${other.medianDaysToSell} days at ${other.dealershipName} vs ${local.medianDaysToSell} days here`,
      `${days} days in stock`,
    ]);
  }

  // RULE-3: aging AND no price reduction in the vehicle's history.
  if (isAging && history.latestPriceReductionDaysAgo === null) {
    return make('PRICE_REDUCTION_PLANNED', 'RULE-3', [`${days} days in stock`, ...(vsModel ? [vsModel] : []), 'No price change yet']);
  }

  // RULE-4: at risk (61–90 days, or > 1.5× model benchmark) AND no action logged.
  if (tier === 'AT_RISK' && !history.hasAnyAction) {
    const why = vsModel
      ? `Slower than usual for this model (${days} vs ${resolved!.medianDaysToSell} days)`
      : `${days} days in stock, approaching the ${cfg.agingThresholdDays}-day aging threshold`;
    return make('PROMOTION', 'RULE-4', [why]);
  }

  return null;
}

/** Full insight for one live vehicle. */
export function evaluateVehicle(input: {
  vehicle: VehicleFacts;
  actions: ActionFact[];
  benchmarks: BenchmarkSet;
  costSettings: HoldingCostSettings;
  today: LocalDate;
  config: InsightsConfig;
}): VehicleInsight {
  const { vehicle, actions, benchmarks, costSettings, today, config } = input;
  const resolved = resolveBenchmark(benchmarks, config);
  const tier = riskTier(vehicle.daysInStock, resolved, config);
  const cost = holdingCost(vehicle.daysInStock, vehicle.listPrice, costSettings);
  const history = summariseHistory(actions, today);
  return {
    riskTier: tier,
    holdingCost: cost,
    priorityScore: priorityScore(vehicle, tier, cost, history, config),
    reasons: reasonChips(vehicle, tier, cost, history, resolved, config),
    recommendation: recommend(vehicle, tier, history, benchmarks, resolved, config),
    benchmark: resolved,
  };
}

// ---------------------------------------------------------------------------------------------
// I5 — action effectiveness
// ---------------------------------------------------------------------------------------------

export interface ActionOutcome {
  actionType: ActionType;
  /** Days from the action to the vehicle's sale; null while unsold (or sold before the action). */
  daysToSale: number | null;
}

export interface ActionEffectiveness {
  actionType: ActionType;
  actionsLogged: number;
  soldAfterAction: number;
  medianDaysToSale: number | null;
  sufficientData: boolean;
}

export const MIN_EFFECTIVENESS_OUTCOMES = 10;

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function actionEffectiveness(
  outcomes: ActionOutcome[],
  actionTypes: readonly ActionType[],
  minOutcomes = MIN_EFFECTIVENESS_OUTCOMES,
): ActionEffectiveness[] {
  return actionTypes.map((actionType) => {
    const ofType = outcomes.filter((o) => o.actionType === actionType);
    const sold = ofType.map((o) => o.daysToSale).filter((d): d is number => d !== null);
    const sufficientData = sold.length >= minOutcomes;
    return {
      actionType,
      actionsLogged: ofType.length,
      soldAfterAction: sold.length,
      // Below the minimum sample the median is withheld, so the UI shows "not enough data yet" (I5).
      medianDaysToSale: sufficientData ? median(sold) : null,
      sufficientData,
    };
  });
}
