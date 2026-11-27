import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../src/app.js';
import type { Db } from '../../src/lib/prisma.js';
import type { createMetrics } from '../../src/observability/metrics.js';
import { auth, buildTestApp, createDealership, createUser, createVehicle, resetDb, tokenFor } from '../helpers/testApp.js';

let app: App;
let db: Db;
let metrics: ReturnType<typeof createMetrics>;

beforeAll(async () => {
  ({ app, db, metrics } = await buildTestApp());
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
  const vehicle = await createVehicle(db, dealership.id, { daysInStock: 104 });
  return { dealership, manager, vehicle, token: tokenFor(app, manager) };
}

function post(token: string, vehicleId: string, body: Record<string, unknown>, key: string | null = randomUUID()) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/vehicles/${vehicleId}/actions`,
    headers: { ...auth(token), ...(key ? { 'idempotency-key': key } : {}) },
    payload: body,
  });
}

describe('POST /api/v1/vehicles/:id/actions — log a status / proposed action (R3)', () => {
  it('persists the action, returns 201 and makes it the vehicle’s current status', async () => {
    const { vehicle, token, manager } = await setup();
    const res = await post(token, vehicle.id, { actionType: 'PRICE_REDUCTION_PLANNED', note: '  Drop £750  ' });
    expect(res.statusCode).toBe(201);
    const action = res.json();
    expect(action).toMatchObject({
      vehicleId: vehicle.id,
      actionType: 'PRICE_REDUCTION_PLANNED',
      note: 'Drop £750',
      source: 'MANUAL',
      ruleId: null,
      createdBy: { id: manager.id, displayName: manager.displayName },
    });

    const detail = (await app.inject({ method: 'GET', url: `/api/v1/vehicles/${vehicle.id}`, headers: auth(token) })).json();
    expect(detail.latestAction).toMatchObject({ id: action.id, actionType: 'PRICE_REDUCTION_PLANNED' });
    // The list view shows it too (denormalised latest pointer).
    const listed = (await app.inject({ method: 'GET', url: '/api/v1/vehicles', headers: auth(token) })).json();
    expect(listed.data[0].latestAction.id).toBe(action.id);
  });

  it('keeps an append-only history, newest first', async () => {
    const { vehicle, token } = await setup();
    await post(token, vehicle.id, { actionType: 'PROMOTION' });
    await post(token, vehicle.id, { actionType: 'PRICE_REDUCTION_PLANNED' });
    await post(token, vehicle.id, { actionType: 'HOLD', note: 'Waiting for customer' });

    const history = (await app.inject({ method: 'GET', url: `/api/v1/vehicles/${vehicle.id}/actions`, headers: auth(token) })).json();
    expect(history.data.map((a: { actionType: string }) => a.actionType)).toEqual(['HOLD', 'PRICE_REDUCTION_PLANNED', 'PROMOTION']);
  });

  it('records when an action came from a suggestion (feedback loop §4.2)', async () => {
    const { vehicle, token } = await setup();
    const res = await post(token, vehicle.id, { actionType: 'PRICE_REDUCTION_PLANNED', source: 'SUGGESTED', ruleId: 'RULE-3' });
    expect(res.json()).toMatchObject({ source: 'SUGGESTED', ruleId: 'RULE-3' });
    expect(await metrics.recommendationsAccepted.get()).toMatchObject({ values: [{ labels: { rule: 'RULE-3' }, value: 1 }] });
  });

  it('validates the body: enum, note length, ruleId for suggestions, note for OTHER', async () => {
    const { vehicle, token } = await setup();
    const bad = [
      { actionType: 'DISCOUNT' },
      { actionType: 'HOLD', note: 'x'.repeat(1001) },
      { actionType: 'HOLD', source: 'SUGGESTED' },
      { actionType: 'OTHER' },
    ];
    for (const body of bad) {
      const res = await post(token, vehicle.id, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
    expect(await db.vehicleAction.count()).toBe(0);
  });

  it('requires an Idempotency-Key header', async () => {
    const { vehicle, token } = await setup();
    const res = await post(token, vehicle.id, { actionType: 'HOLD' }, null);
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 for a malformed or unknown vehicle id', async () => {
    const { token } = await setup();
    expect((await post(token, 'not-a-uuid', { actionType: 'HOLD' })).statusCode).toBe(400);
    expect((await post(token, randomUUID(), { actionType: 'HOLD' })).statusCode).toBe(404);
  });

  it('refuses to log actions on sold vehicles', async () => {
    const { dealership, token } = await setup();
    const sold = await createVehicle(db, dealership.id, { status: 'SOLD', daysInStock: 30, soldAt: '2026-11-20' });
    const res = await post(token, sold.id, { actionType: 'HOLD' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('VEHICLE_NOT_IN_STOCK');
  });
});

describe('authorisation & tenancy', () => {
  it('VIEWER is read-only (403)', async () => {
    const { dealership, vehicle } = await setup();
    const viewer = await createUser(db, dealership.id, 'VIEWER');
    const res = await post(tokenFor(app, viewer), vehicle.id, { actionType: 'HOLD' });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect(await db.vehicleAction.count()).toBe(0);
  });

  it('a manager cannot log an action on another dealership’s vehicle (404, nothing written)', async () => {
    const { vehicle } = await setup();
    const other = await createDealership(db);
    const intruder = await createUser(db, other.id, 'MANAGER');
    const res = await post(tokenFor(app, intruder), vehicle.id, { actionType: 'SEND_TO_AUCTION' });
    expect(res.statusCode).toBe(404);
    expect(await db.vehicleAction.count()).toBe(0);
  });
});

describe('reliability: retries, double clicks and concurrent managers', () => {
  it('a retried request with the same Idempotency-Key returns the original action, no duplicate', async () => {
    const { vehicle, token } = await setup();
    const key = randomUUID();
    const first = await post(token, vehicle.id, { actionType: 'PROMOTION', note: 'Weekend offer' }, key);
    const retry = await post(token, vehicle.id, { actionType: 'PROMOTION', note: 'Weekend offer' }, key);
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.json().id).toBe(first.json().id);
    expect(await db.vehicleAction.count()).toBe(1);
  });

  it('reusing a key for a different request is rejected (409)', async () => {
    const { vehicle, token } = await setup();
    const key = randomUUID();
    await post(token, vehicle.id, { actionType: 'PROMOTION' }, key);
    const res = await post(token, vehicle.id, { actionType: 'SEND_TO_AUCTION' }, key);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('concurrent double-submit with one key creates exactly one action', async () => {
    const { vehicle, token } = await setup();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => post(token, vehicle.id, { actionType: 'HOLD' }, key)));
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    expect(await db.vehicleAction.count()).toBe(1);
  });

  it('concurrent writers: every action is kept and latest_action_id points at the newest', async () => {
    const { dealership, vehicle } = await setup();
    const managers = await Promise.all(Array.from({ length: 8 }, () => createUser(db, dealership.id, 'MANAGER')));
    await Promise.all(managers.map((m) => post(tokenFor(app, m), vehicle.id, { actionType: 'PROMOTION' })));

    const actions = await db.vehicleAction.findMany({ where: { vehicleId: vehicle.id }, orderBy: { createdAt: 'desc' } });
    expect(actions).toHaveLength(8);
    const v = await db.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    expect(v.latestActionId).toBe(actions[0]!.id);
  });

  it('the database itself forbids rewriting history (append-only trigger)', async () => {
    const { vehicle, token } = await setup();
    const id = (await post(token, vehicle.id, { actionType: 'HOLD' })).json().id;
    await expect(db.$executeRaw`UPDATE vehicle_actions SET note = 'tampered' WHERE id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(db.$executeRaw`DELETE FROM vehicle_actions WHERE id = ${id}::uuid`).rejects.toThrow(/append-only/);
  });
});
