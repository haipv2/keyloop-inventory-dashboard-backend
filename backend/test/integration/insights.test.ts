import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../src/app.js';
import { computeBenchmarks } from '../../src/jobs/benchmarks.js';
import { addDays } from '../../src/lib/dates.js';
import type { Db } from '../../src/lib/prisma.js';
import {
  auth,
  buildTestApp,
  createAction,
  createDealership,
  createUser,
  createVehicle,
  resetDb,
  TODAY,
  tokenFor,
} from '../helpers/testApp.js';

let app: App;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await buildTestApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(db);
});

/** Sold history: `count` vehicles of make/model that took `daysToSell` days each. */
async function soldHistory(dealershipId: string, make: string, model: string, daysToSell: number[], soldDaysAgo = 30) {
  for (const d of daysToSell) {
    const soldAt = addDays(TODAY, -soldDaysAgo);
    await createVehicle(db, dealershipId, { make, model, status: 'SOLD', soldAt, stockedAt: addDays(soldAt, -d) });
  }
}

describe('benchmark job (§4.3)', () => {
  it('computes median / p75 days-to-sell per dealership and group-wide from the last 12 months', async () => {
    const a = await createDealership(db, { code: 'AAA' });
    const b = await createDealership(db, { code: 'BBB' });
    await soldHistory(a.id, 'Ford', 'Focus', [10, 20, 30, 40, 50]);
    await soldHistory(b.id, 'Ford', 'Focus', [60, 70, 80]);
    await soldHistory(a.id, 'Ford', 'Focus', [999], 400); // outside the 12-month window
    await createVehicle(db, a.id, { make: 'Ford', model: 'Focus', daysInStock: 15 }); // unsold: ignored

    const result = await computeBenchmarks(db, { today: TODAY });
    expect(result.rows).toBe(3);
    const rows = await db.modelBenchmark.findMany({ orderBy: { sampleSize: 'asc' } });
    const byScope = Object.fromEntries(rows.map((r) => [r.dealershipId ?? 'GROUP', r]));
    expect(byScope[a.id]).toMatchObject({ medianDaysToSell: 30, p75DaysToSell: 40, sampleSize: 5 });
    expect(byScope[b.id]).toMatchObject({ medianDaysToSell: 70, sampleSize: 3 });
    expect(byScope.GROUP).toMatchObject({ medianDaysToSell: 45, sampleSize: 8 });

    // Re-running replaces, never duplicates.
    await computeBenchmarks(db, { today: TODAY });
    expect(await db.modelBenchmark.count()).toBe(3);
  });
});

describe('insights on the read path (I1–I4)', () => {
  it('suggests a transfer when another branch sells the model ≥ 30 % faster (RULE-2), with reasons', async () => {
    const here = await createDealership(db, { code: 'SLOW', name: 'Slow Motors' });
    const there = await createDealership(db, { code: 'FAST', name: 'Fast Motors' });
    await soldHistory(here.id, 'Ford', 'Focus', [40, 40, 40, 40, 40]);
    await soldHistory(there.id, 'Ford', 'Focus', [20, 20, 20, 20, 20]);
    await computeBenchmarks(db, { today: TODAY });
    const manager = await createUser(db, here.id);
    const v = await createVehicle(db, here.id, { make: 'Ford', model: 'Focus', daysInStock: 100 });

    const body = (await app.inject({ method: 'GET', url: `/api/v1/vehicles/${v.id}`, headers: auth(tokenFor(app, manager)) })).json();
    expect(body).toMatchObject({
      riskTier: 'AGING',
      benchmark: { scope: 'DEALERSHIP', medianDaysToSell: 40, sampleSize: 5 },
      recommendation: {
        actionType: 'TRANSFER_TO_BRANCH',
        ruleId: 'RULE-2',
        reasons: ['Sells in 20 days at Fast Motors vs 40 days here', '100 days in stock'],
      },
      holdingCost: { daily: 14, total: 1400, currency: 'GBP' },
    });
    expect(body.reasons.map((r: { code: string }) => r.code)).toEqual(['AGING_NO_PLAN', 'SLOWER_THAN_MODEL']);
  });

  it('early warning: a fast-selling model is AT_RISK long before 90 days (I1)', async () => {
    const d = await createDealership(db);
    await soldHistory(d.id, 'Toyota', 'Yaris', [10, 12, 14, 16, 18]); // median 14 → at risk beyond 21 days
    await computeBenchmarks(db, { today: TODAY });
    const manager = await createUser(db, d.id);
    const v = await createVehicle(db, d.id, { make: 'Toyota', model: 'Yaris', daysInStock: 25 });
    const body = (await app.inject({ method: 'GET', url: `/api/v1/vehicles/${v.id}`, headers: auth(tokenFor(app, manager)) })).json();
    expect(body).toMatchObject({ riskTier: 'AT_RISK', isAging: false, recommendation: { ruleId: 'RULE-4', actionType: 'PROMOTION' } });
  });

  it('attention queue: only AT_RISK or worse, highest priority first, with suggested actions (I3)', async () => {
    const d = await createDealership(db);
    const manager = await createUser(db, d.id);
    const token = tokenFor(app, manager);
    await createVehicle(db, d.id, { daysInStock: 10, stockNumber: 'FRESH' });
    await createVehicle(db, d.id, { daysInStock: 45, stockNumber: 'WATCH' });
    await createVehicle(db, d.id, { daysInStock: 70, stockNumber: 'ATRISK' });
    await createVehicle(db, d.id, { daysInStock: 150, stockNumber: 'CRIT-NOPLAN', listPrice: 40_000 });
    const planned = await createVehicle(db, d.id, { daysInStock: 150, stockNumber: 'CRIT-FRESHPLAN', listPrice: 40_000 });
    await createAction(db, planned.id, manager.id, 'PRICE_REDUCTION_PLANNED', new Date('2026-11-24T10:00:00Z'));
    const reduced = await createVehicle(db, d.id, { daysInStock: 130, stockNumber: 'REDUCED-STALE' });
    await createAction(db, reduced.id, manager.id, 'PRICE_REDUCTION_PLANNED', new Date('2026-11-01T10:00:00Z'));
    await createVehicle(db, d.id, { daysInStock: 200, stockNumber: 'SOLD', status: 'SOLD', soldAt: TODAY });

    const res = await app.inject({ method: 'GET', url: '/api/v1/insights/attention?limit=10', headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const order = body.data.map((v: { stockNumber: string }) => v.stockNumber);
    expect(body.totalNeedingAttention).toBe(4);
    expect(order[0]).toBe('CRIT-NOPLAN');
    expect(order).not.toContain('FRESH');
    expect(order).not.toContain('WATCH');
    expect(order).not.toContain('SOLD');
    const byStock = Object.fromEntries(body.data.map((v: { stockNumber: string }) => [v.stockNumber, v]));
    expect(byStock['CRIT-NOPLAN'].recommendation.ruleId).toBe('RULE-3');
    expect(byStock['REDUCED-STALE'].recommendation.ruleId).toBe('RULE-1');
    expect(byStock['CRIT-FRESHPLAN'].recommendation).toBeNull(); // plan in progress
    expect(byStock.ATRISK.recommendation.ruleId).toBe('RULE-4');

    const limited = (await app.inject({ method: 'GET', url: '/api/v1/insights/attention?limit=1', headers: auth(token) })).json();
    expect(limited.data).toHaveLength(1);
    expect(limited.totalNeedingAttention).toBe(4);
  });

  it('action effectiveness: days from action to sale per action type and per rule (I5)', async () => {
    const d = await createDealership(db);
    const manager = await createUser(db, d.id);
    // 10 vehicles sold N days after a price reduction → enough data
    for (let i = 0; i < 10; i++) {
      const v = await createVehicle(db, d.id, { status: 'SOLD', stockedAt: '2026-06-01', soldAt: addDays('2026-09-01', i * 2) });
      await db.vehicleAction.create({
        data: { vehicleId: v.id, createdBy: manager.id, actionType: 'PRICE_REDUCTION_PLANNED', idempotencyKey: `k${i}`, createdAt: new Date('2026-09-01T09:00:00Z'), source: 'SUGGESTED', ruleId: 'RULE-3' },
      });
    }
    // 2 auctions: one sold after 6 days, one still in stock
    const sold = await createVehicle(db, d.id, { status: 'SOLD', stockedAt: '2026-06-01', soldAt: '2026-10-07' });
    await createAction(db, sold.id, manager.id, 'SEND_TO_AUCTION', new Date('2026-10-01T09:00:00Z'));
    const unsold = await createVehicle(db, d.id, { daysInStock: 140 });
    await createAction(db, unsold.id, manager.id, 'SEND_TO_AUCTION', new Date('2026-11-01T09:00:00Z'));

    const body = (await app.inject({ method: 'GET', url: '/api/v1/insights/action-effectiveness', headers: auth(tokenFor(app, manager)) })).json();
    const byType = Object.fromEntries(body.byActionType.map((r: { actionType: string }) => [r.actionType, r]));
    expect(byType.PRICE_REDUCTION_PLANNED).toEqual({ actionType: 'PRICE_REDUCTION_PLANNED', actionsLogged: 10, soldAfterAction: 10, medianDaysToSale: 9, sufficientData: true });
    expect(byType.SEND_TO_AUCTION).toEqual({ actionType: 'SEND_TO_AUCTION', actionsLogged: 2, soldAfterAction: 1, medianDaysToSale: null, sufficientData: false });
    expect(body.byRule).toEqual([{ ruleId: 'RULE-3', actionsFromSuggestion: 10, soldAfterAction: 10, medianDaysToSale: 9, sufficientData: true }]);
  });
});
