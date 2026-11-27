import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../src/app.js';
import type { Db } from '../../src/lib/prisma.js';
import {
  auth,
  buildTestApp,
  createAction,
  createDealership,
  createUser,
  createVehicle,
  resetDb,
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

async function setup() {
  const dealership = await createDealership(db);
  const manager = await createUser(db, dealership.id, 'MANAGER');
  return { dealership, manager, token: tokenFor(app, manager) };
}

const list = (token: string, qs = '') => app.inject({ method: 'GET', url: `/api/v1/vehicles${qs}`, headers: auth(token) });

describe('GET /api/v1/vehicles — inventory visualisation (R1)', () => {
  it('lists live stock with derived days in stock, newest-aging first by default', async () => {
    const { dealership, token } = await setup();
    await createVehicle(db, dealership.id, { daysInStock: 5 });
    await createVehicle(db, dealership.id, { daysInStock: 120 });
    await createVehicle(db, dealership.id, { daysInStock: 40 });

    const res = await list(token);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.data.map((v: { daysInStock: number }) => v.daysInStock)).toEqual([120, 40, 5]);
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('hides SOLD / REMOVED by default but reaches them through the status filter (A2)', async () => {
    const { dealership, token } = await setup();
    await createVehicle(db, dealership.id, { status: 'IN_STOCK' });
    await createVehicle(db, dealership.id, { status: 'RESERVED' });
    await createVehicle(db, dealership.id, { status: 'SOLD', daysInStock: 50, soldAt: '2026-11-01' });
    await createVehicle(db, dealership.id, { status: 'REMOVED' });

    expect((await list(token)).json().total).toBe(2);
    const sold = (await list(token, '?status=SOLD')).json();
    expect(sold.total).toBe(1);
    // A sold vehicle's age stops at its sale date and it carries no live insights.
    expect(sold.data[0]).toMatchObject({ status: 'SOLD', daysInStock: 25, isAging: false, riskTier: null, recommendation: null });
    expect((await list(token, '?status=sold,removed,in_stock')).json().total).toBe(3);
  });

  it('filters by make, model, age range and VIN / stock-number search', async () => {
    const { dealership, token } = await setup();
    await createVehicle(db, dealership.id, { make: 'Ford', model: 'Focus', daysInStock: 10, vin: 'WF0AAAAAAAA111111' });
    await createVehicle(db, dealership.id, { make: 'Ford', model: 'Kuga', daysInStock: 45, stockNumber: 'KUGA-77' });
    await createVehicle(db, dealership.id, { make: 'BMW', model: 'X5', daysInStock: 95 });
    await createVehicle(db, dealership.id, { make: 'BMW', model: 'X5', daysInStock: 30 });

    expect((await list(token, '?make=Ford')).json().total).toBe(2);
    expect((await list(token, '?make=Ford&model=Kuga')).json().data[0].model).toBe('Kuga');
    // Age range is inclusive on both ends.
    const range = (await list(token, '?minAgeDays=30&maxAgeDays=45')).json();
    expect(range.data.map((v: { daysInStock: number }) => v.daysInStock).sort()).toEqual([30, 45]);
    expect((await list(token, '?q=aaa111')).json().total).toBe(1);
    expect((await list(token, '?q=kuga-77')).json().total).toBe(1);
    // LIKE wildcards in the search term are treated literally.
    expect((await list(token, '?q=%25')).json().total).toBe(0);
  });

  it('sorts by whitelisted fields and paginates with a stable order and total', async () => {
    const { dealership, token } = await setup();
    for (const price of [30_000, 10_000, 20_000, 40_000, 50_000]) await createVehicle(db, dealership.id, { listPrice: price });

    const page1 = (await list(token, '?sort=listPrice:asc&pageSize=2&page=1')).json();
    const page3 = (await list(token, '?sort=listPrice:asc&pageSize=2&page=3')).json();
    expect(page1).toMatchObject({ page: 1, pageSize: 2, total: 5 });
    expect(page1.data.map((v: { listPrice: number }) => v.listPrice)).toEqual([10_000, 20_000]);
    expect(page3.data.map((v: { listPrice: number }) => v.listPrice)).toEqual([50_000]);
    const beyond = (await list(token, '?pageSize=2&page=9')).json();
    expect(beyond).toMatchObject({ total: 5, data: [] });
  });

  it('rejects invalid filters with the error envelope', async () => {
    const { token } = await setup();
    for (const qs of ['?sort=vin:asc', '?minAgeDays=50&maxAgeDays=10', '?pageSize=1000', '?status=PARKED', '?model=Focus', '?aging=maybe']) {
      const res = await list(token, qs);
      expect(res.statusCode, qs).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'VALIDATION_ERROR', requestId: expect.any(String) });
    }
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/vehicles' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHORIZED');
    const forged = await app.inject({ method: 'GET', url: '/api/v1/vehicles', headers: auth('not.a.jwt') });
    expect(forged.statusCode).toBe(401);
  });
});

describe('aging stock identification (R2)', () => {
  it('flags vehicles on day 91 but not day 90, computed by the database with the injected clock', async () => {
    const { dealership, token } = await setup();
    await createVehicle(db, dealership.id, { daysInStock: 90, stockNumber: 'D90' });
    await createVehicle(db, dealership.id, { daysInStock: 91, stockNumber: 'D91' });
    await createVehicle(db, dealership.id, { daysInStock: 200, stockNumber: 'D200' });

    const all = (await list(token)).json().data as { stockNumber: string; isAging: boolean; ageBucket: string }[];
    const byStock = Object.fromEntries(all.map((v) => [v.stockNumber, v]));
    expect(byStock.D90).toMatchObject({ isAging: false, ageBucket: '61-90' });
    expect(byStock.D91).toMatchObject({ isAging: true, ageBucket: '90+' });

    const aging = (await list(token, '?aging=true')).json();
    expect(aging.data.map((v: { stockNumber: string }) => v.stockNumber).sort()).toEqual(['D200', 'D91']);
  });

  it('becomes aging the next day with no job or stored flag (time moves, data does not)', async () => {
    const { dealership, manager } = await setup();
    await createVehicle(db, dealership.id, { stockedAt: '2026-08-28' }); // 90 days on 2026-11-26
    const tomorrow = await buildTestApp({ now: '2026-11-27T12:00:00Z' });
    try {
      const res = await tomorrow.app.inject({ method: 'GET', url: '/api/v1/vehicles?aging=true', headers: auth(tokenFor(tomorrow.app, manager)) });
      expect(res.json().data[0]).toMatchObject({ daysInStock: 91, isAging: true });
    } finally {
      await tomorrow.app.close();
    }
    expect((await list(tokenFor(app, manager), '?aging=true')).json().total).toBe(0);
  });

  it('uses the dealership timezone for "today"', async () => {
    // 2026-11-26 23:30 UTC is already 2026-11-27 in Tokyo.
    const tokyo = await createDealership(db, { timezone: 'Asia/Tokyo' });
    const user = await createUser(db, tokyo.id);
    await createVehicle(db, tokyo.id, { stockedAt: '2026-08-28' });
    const late = await buildTestApp({ now: '2026-11-26T23:30:00Z' });
    try {
      const body = (await late.app.inject({ method: 'GET', url: '/api/v1/vehicles', headers: auth(tokenFor(late.app, user)) })).json();
      expect(body.data[0]).toMatchObject({ daysInStock: 91, isAging: true });
    } finally {
      await late.app.close();
    }
  });

  it('summary: totals, aging %, average age, buckets, holding cost and data freshness', async () => {
    const { dealership, token } = await setup();
    // floor-plan 7.3 %, overhead 10 → a 20 000 car costs 14.00 / day
    await createVehicle(db, dealership.id, { daysInStock: 10 });
    await createVehicle(db, dealership.id, { daysInStock: 50 });
    await createVehicle(db, dealership.id, { daysInStock: 80 });
    const withPlan = await createVehicle(db, dealership.id, { daysInStock: 100 });
    await createVehicle(db, dealership.id, { daysInStock: 160 });
    await createVehicle(db, dealership.id, { daysInStock: 300, status: 'SOLD', soldAt: '2026-11-01' });
    const manager = await createUser(db, dealership.id);
    await createAction(db, withPlan.id, manager.id, 'PROMOTION', new Date('2026-11-20T10:00:00Z'));

    const res = await app.inject({ method: 'GET', url: '/api/v1/inventory/summary', headers: auth(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      asOfDate: '2026-11-26',
      agingThresholdDays: 90,
      totalVehicles: 5,
      agingVehicles: 2,
      agingPercentage: 40,
      averageDaysInStock: 80,
      agingWithoutAction: 1,
      ageBuckets: [
        { bucket: '0-30', count: 1 },
        { bucket: '31-60', count: 1 },
        { bucket: '61-90', count: 1 },
        { bucket: '90+', count: 2 },
      ],
      holdingCost: { agingTotal: 3640, allStockTotal: 5600, currency: 'GBP' },
      dataAsOf: '2026-11-26T12:00:00.000Z',
      dataIsStale: false,
    });
  });

  it('summary marks data stale when the last DMS sync is too old or missing', async () => {
    const old = await createDealership(db, { lastSyncedAt: new Date('2026-11-26T10:00:00Z') });
    const never = await createDealership(db, { lastSyncedAt: null });
    for (const d of [old, never]) {
      const user = await createUser(db, d.id, 'VIEWER');
      const body = (await app.inject({ method: 'GET', url: '/api/v1/inventory/summary', headers: auth(tokenFor(app, user)) })).json();
      expect(body.dataIsStale).toBe(true);
    }
  });
});

describe('tenant isolation (§8)', () => {
  it('never returns another dealership’s vehicles, facets or details', async () => {
    const a = await setup();
    const other = await createDealership(db);
    const foreign = await createVehicle(db, other.id, { make: 'Tesla', model: 'Model 3' });
    await createVehicle(db, a.dealership.id, { make: 'Ford' });

    const listed = (await list(a.token)).json();
    expect(listed.total).toBe(1);
    expect(listed.data[0].make).toBe('Ford');
    const facets = (await app.inject({ method: 'GET', url: '/api/v1/vehicles/facets', headers: auth(a.token) })).json();
    expect(facets.makes.map((m: { make: string }) => m.make)).toEqual(['Ford']);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/vehicles/${foreign.id}`, headers: auth(a.token) });
    expect(detail.statusCode).toBe(404);
    const history = await app.inject({ method: 'GET', url: `/api/v1/vehicles/${foreign.id}/actions`, headers: auth(a.token) });
    expect(history.statusCode).toBe(404);
  });

  it('ignores any dealership the client tries to pass in the query', async () => {
    const a = await setup();
    const other = await createDealership(db);
    await createVehicle(db, other.id);
    const res = await list(a.token, `?dealershipId=${other.id}`);
    expect(res.json().total).toBe(0);
  });
});

describe('GET /api/v1/vehicles/facets', () => {
  it('returns makes with nested models and counts for live stock only', async () => {
    const { dealership, token } = await setup();
    await createVehicle(db, dealership.id, { make: 'Ford', model: 'Focus' });
    await createVehicle(db, dealership.id, { make: 'Ford', model: 'Focus' });
    await createVehicle(db, dealership.id, { make: 'Ford', model: 'Kuga' });
    await createVehicle(db, dealership.id, { make: 'Audi', model: 'A3', status: 'SOLD', soldAt: '2026-11-25' });
    const body = (await app.inject({ method: 'GET', url: '/api/v1/vehicles/facets', headers: auth(token) })).json();
    expect(body).toEqual({
      makes: [{ make: 'Ford', count: 3, models: [{ model: 'Focus', count: 2 }, { model: 'Kuga', count: 1 }] }],
    });
  });
});
