/**
 * Insights configuration (§4) — the tunable thresholds and weights used by the insights rules
 * (services/insightsRules.ts). Pure data: overridable per deployment through `buildApp({ insightsConfig })`.
 */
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
