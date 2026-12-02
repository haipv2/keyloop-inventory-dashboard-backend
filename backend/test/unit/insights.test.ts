import { describe, expect, it } from 'vitest';
import {
  actionEffectiveness,
  evaluateVehicle,
  holdingCost,
  median,
  resolveBenchmark,
  riskTier,
  type ActionFact,
  type BenchmarkSet,
} from '../../src/services/insightsRules.js';
import { defaultInsightsConfig } from '../../src/config/insights.js';
import { addDays } from '../../src/lib/dates.js';
import { benchmarkSetFor } from '../../src/services/insightsService.js';

const cfg = defaultInsightsConfig(90);
const TODAY = '2026-11-26';
const cost = { floorplanRatePct: 7.3, dailyOverhead: 10, currency: 'GBP' };
const daysAgo = (n: number) => addDays(TODAY, -n);

function evaluate(daysInStock: number, actions: ActionFact[] = [], benchmarks: BenchmarkSet = {}, listPrice = 20_000) {
  return evaluateVehicle({
    vehicle: { make: 'Ford', model: 'Focus', daysInStock, listPrice },
    actions,
    benchmarks,
    costSettings: cost,
    today: TODAY,
    config: cfg,
  });
}

const bench = (median: number, sampleSize = 20) => ({ medianDaysToSell: median, p75DaysToSell: Math.round(median * 1.3), sampleSize });

// ------------------------------------------------------------------------------------------------ I1
describe('riskTier (I1)', () => {
  it.each([
    [0, 'FRESH'],
    [30, 'FRESH'],
    [31, 'WATCH'],
    [60, 'WATCH'],
    [61, 'AT_RISK'],
    [90, 'AT_RISK'],
    [91, 'AGING'],
    [120, 'AGING'],
    [121, 'CRITICAL'],
  ])('%i days without benchmark → %s', (days, tier) => {
    expect(riskTier(days, null, cfg)).toBe(tier);
  });

  it('promotes to AT_RISK early once past 1.5× the model median days-to-sell', () => {
    const b = { ...bench(20), scope: 'DEALERSHIP' as const };
    expect(riskTier(30, b, cfg)).toBe('FRESH'); // 30 = 1.5 × 20, not beyond
    expect(riskTier(31, b, cfg)).toBe('AT_RISK');
    expect(riskTier(25, b, cfg)).toBe('FRESH');
  });

  it('never demotes: a slow-selling model does not make an aging vehicle look fresh', () => {
    const slow = { ...bench(200), scope: 'GROUP' as const };
    expect(riskTier(95, slow, cfg)).toBe('AGING');
  });
});

describe('resolveBenchmark (§4.3 fallback)', () => {
  it('prefers the dealership figure when it has enough sales', () => {
    expect(resolveBenchmark({ local: bench(30, 5), group: bench(40) }, cfg)).toMatchObject({ scope: 'DEALERSHIP', medianDaysToSell: 30 });
  });
  it('falls back to the group figure below 5 local sales', () => {
    expect(resolveBenchmark({ local: bench(30, 4), group: bench(40) }, cfg)).toMatchObject({ scope: 'GROUP', medianDaysToSell: 40 });
  });
  it('returns no benchmark when neither has enough data', () => {
    expect(resolveBenchmark({ local: bench(30, 2), group: bench(40, 4) }, cfg)).toBeNull();
    expect(resolveBenchmark({}, cfg)).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------ I2
describe('holdingCost (I2)', () => {
  it('= days × (price × floor-plan rate / 365 + daily overhead)', () => {
    // 20 000 × 7.3 % / 365 = 4.00 per day interest + 10 overhead = 14.00 per day
    expect(holdingCost(100, 20_000, cost)).toEqual({ daily: 14, total: 1400, currency: 'GBP' });
    expect(holdingCost(0, 20_000, cost).total).toBe(0);
  });
  it('rounds to 2 decimals', () => {
    expect(holdingCost(3, 12_345, { floorplanRatePct: 6.5, dailyOverhead: 8.25, currency: 'GBP' })).toEqual({
      daily: 10.45,
      total: 31.35,
      currency: 'GBP',
    });
  });
});

// ------------------------------------------------------------------------------------------------ I3
describe('priorityScore (I3)', () => {
  it('stays within 0–100', () => {
    expect(evaluate(0).priorityScore).toBeGreaterThanOrEqual(0);
    const worst = evaluate(400, [{ actionType: 'HOLD', loggedOn: daysAgo(60) }], {}, 90_000);
    expect(worst.priorityScore).toBeLessThanOrEqual(100);
  });

  it('ranks an aging vehicle with no plan above the same vehicle with a fresh plan', () => {
    const noPlan = evaluate(100);
    const freshPlan = evaluate(100, [{ actionType: 'PROMOTION', loggedOn: daysAgo(2) }]);
    expect(noPlan.priorityScore).toBeGreaterThan(freshPlan.priorityScore);
  });

  it('raises the score when a plan has gone stale (≥ 14 days, still unsold)', () => {
    const fresh = evaluate(100, [{ actionType: 'PROMOTION', loggedOn: daysAgo(13) }]);
    const stale = evaluate(100, [{ actionType: 'PROMOTION', loggedOn: daysAgo(14) }]);
    expect(stale.priorityScore).toBeGreaterThan(fresh.priorityScore);
    expect(stale.reasons.map((r) => r.code)).toContain('STALE_PLAN');
    expect(fresh.reasons.map((r) => r.code)).not.toContain('STALE_PLAN');
  });

  it('increases with age and with holding cost', () => {
    expect(evaluate(150).priorityScore).toBeGreaterThan(evaluate(95).priorityScore);
    expect(evaluate(100, [], {}, 60_000).priorityScore).toBeGreaterThan(evaluate(100, [], {}, 10_000).priorityScore);
  });
});

// ------------------------------------------------------------------------------------------------ I4
describe('recommend (I4 / §4.2 rules)', () => {
  it('RULE-1: > 120 days with a price reduction ≥ 14 days ago → SEND_TO_AUCTION', () => {
    const r = evaluate(130, [{ actionType: 'PRICE_REDUCTION_PLANNED', loggedOn: daysAgo(20) }]).recommendation;
    expect(r).toMatchObject({ actionType: 'SEND_TO_AUCTION', ruleId: 'RULE-1' });
    expect(r!.reasons[0]).toBe('Already reduced 20 days ago; still unsold at 130 days');
  });

  it('RULE-1 does not fire at exactly 120 days', () => {
    const r = evaluate(120, [{ actionType: 'PRICE_REDUCTION_PLANNED', loggedOn: daysAgo(20) }]).recommendation;
    expect(r?.ruleId).not.toBe('RULE-1');
  });

  it('RULE-2: aging and another branch sells the model ≥ 30 % faster → TRANSFER_TO_BRANCH', () => {
    const benchmarks: BenchmarkSet = {
      local: bench(40),
      fastestOtherBranch: { ...bench(28), dealershipId: 'b', dealershipName: 'Leeds' }, // 28 = 0.7 × 40
    };
    const r = evaluate(100, [], benchmarks).recommendation;
    expect(r).toMatchObject({ actionType: 'TRANSFER_TO_BRANCH', ruleId: 'RULE-2' });
    expect(r!.reasons[0]).toBe('Sells in 28 days at Leeds vs 40 days here');
  });

  it('RULE-2 needs a real difference and enough sales on both sides', () => {
    const notFastEnough = { local: bench(40), fastestOtherBranch: { ...bench(29), dealershipId: 'b', dealershipName: 'Leeds' } };
    expect(evaluate(100, [], notFastEnough).recommendation?.ruleId).toBe('RULE-3');
    const thinData = { local: bench(40, 3), fastestOtherBranch: { ...bench(10), dealershipId: 'b', dealershipName: 'Leeds' } };
    expect(evaluate(100, [], thinData).recommendation?.ruleId).toBe('RULE-3');
  });

  it('RULE-3: aging with no price reduction → PRICE_REDUCTION_PLANNED, explained against the model', () => {
    const r = evaluate(104, [], { local: bench(50) }).recommendation;
    expect(r).toMatchObject({ actionType: 'PRICE_REDUCTION_PLANNED', ruleId: 'RULE-3', rulesetVersion: expect.any(String) });
    expect(r!.reasons).toEqual(['104 days in stock', "2.1× this model's usual time to sell (50 days)", 'No price change yet']);
  });

  it('RULE-4: at risk with no action → PROMOTION', () => {
    expect(evaluate(75).recommendation).toMatchObject({ actionType: 'PROMOTION', ruleId: 'RULE-4' });
    // early-warning AT_RISK (fast-selling model) also qualifies
    const early = evaluate(40, [], { local: bench(20) });
    expect(early.riskTier).toBe('AT_RISK');
    expect(early.recommendation).toMatchObject({ ruleId: 'RULE-4' });
    expect(early.recommendation!.reasons[0]).toBe('Slower than usual for this model (40 vs 20 days)');
  });

  it('rules are evaluated in order: RULE-1 wins over RULE-2', () => {
    const benchmarks: BenchmarkSet = { local: bench(40), fastestOtherBranch: { ...bench(10), dealershipId: 'b', dealershipName: 'Leeds' } };
    const r = evaluate(130, [{ actionType: 'PRICE_REDUCTION_PLANNED', loggedOn: daysAgo(30) }], benchmarks).recommendation;
    expect(r?.ruleId).toBe('RULE-1');
  });

  it('does not suggest anything while a plan logged < 14 days ago is in progress', () => {
    expect(evaluate(130, [{ actionType: 'PRICE_REDUCTION_PLANNED', loggedOn: daysAgo(5) }]).recommendation).toBeNull();
    expect(evaluate(100, [{ actionType: 'HOLD', loggedOn: daysAgo(1) }]).recommendation).toBeNull();
    // …and resumes once the plan is stale: HOLD 20 days ago, never reduced → RULE-3
    expect(evaluate(100, [{ actionType: 'HOLD', loggedOn: daysAgo(20) }]).recommendation?.ruleId).toBe('RULE-3');
  });

  it('gives no suggestion to fresh / watch vehicles', () => {
    expect(evaluate(10).recommendation).toBeNull();
    expect(evaluate(45).recommendation).toBeNull();
  });

  it('at-risk vehicle that already has an action gets no RULE-4 suggestion', () => {
    expect(evaluate(75, [{ actionType: 'PROMOTION', loggedOn: daysAgo(20) }]).recommendation).toBeNull();
  });
});

describe('reason chips', () => {
  it('explains why an aging vehicle needs attention', () => {
    const codes = evaluate(130, [], { local: bench(40) }, 30_000).reasons.map((r) => r.code);
    expect(codes).toEqual(['CRITICAL_AGE', 'AGING_NO_PLAN', 'HIGH_HOLDING_COST', 'SLOWER_THAN_MODEL']);
  });
  it('formats holding cost in the dealership currency', () => {
    const label = evaluate(130, [], {}, 30_000).reasons.find((r) => r.code === 'HIGH_HOLDING_COST')!.label;
    expect(label).toBe('High holding cost (£2,080)');
  });
});

// ------------------------------------------------------------------------------------------------ I5
describe('actionEffectiveness (I5)', () => {
  it('withholds the median below 10 outcomes ("not enough data yet")', () => {
    const outcomes = Array.from({ length: 9 }, (_, i) => ({ actionType: 'PROMOTION' as const, daysToSale: i }));
    const [promo] = actionEffectiveness(outcomes, ['PROMOTION']);
    expect(promo).toEqual({ actionType: 'PROMOTION', actionsLogged: 9, soldAfterAction: 9, medianDaysToSale: null, sufficientData: false });
  });

  it('reports median days from action to sale, ignoring unsold vehicles', () => {
    const sold = [5, 7, 9, 11, 13, 15, 17, 19, 21, 100].map((d) => ({ actionType: 'PRICE_REDUCTION_PLANNED' as const, daysToSale: d }));
    const unsold = [{ actionType: 'PRICE_REDUCTION_PLANNED' as const, daysToSale: null }];
    const [r] = actionEffectiveness([...sold, ...unsold], ['PRICE_REDUCTION_PLANNED']);
    expect(r).toMatchObject({ actionsLogged: 11, soldAfterAction: 10, medianDaysToSale: 14, sufficientData: true });
  });

  it('median of odd/even/empty sets', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('benchmarkSetFor', () => {
  const rows = [
    { dealershipId: null, dealershipName: null, make: 'Ford', model: 'Focus', medianDaysToSell: 35, p75DaysToSell: 45, sampleSize: 90 },
    { dealershipId: 'me', dealershipName: 'Mine', make: 'Ford', model: 'Focus', medianDaysToSell: 50, p75DaysToSell: 60, sampleSize: 30 },
    { dealershipId: 'a', dealershipName: 'A', make: 'Ford', model: 'Focus', medianDaysToSell: 20, p75DaysToSell: 25, sampleSize: 30 },
    { dealershipId: 'b', dealershipName: 'B', make: 'Ford', model: 'Focus', medianDaysToSell: 10, p75DaysToSell: 12, sampleSize: 2 },
    { dealershipId: 'c', dealershipName: 'C', make: 'Ford', model: 'Kuga', medianDaysToSell: 5, p75DaysToSell: 6, sampleSize: 50 },
  ];
  it('splits rows into local / group / fastest other branch with enough sales', () => {
    const set = benchmarkSetFor(rows, 'me', 'Ford', 'Focus', 5);
    expect(set.local?.medianDaysToSell).toBe(50);
    expect(set.group?.medianDaysToSell).toBe(35);
    expect(set.fastestOtherBranch).toMatchObject({ dealershipName: 'A', medianDaysToSell: 20 }); // B has too few sales
  });
});
