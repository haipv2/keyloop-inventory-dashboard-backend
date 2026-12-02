import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPrisma } from '../../src/lib/prisma.js';
import { createMetrics } from '../../src/observability/metrics.js';
import type { App } from '../../src/app.js';
import type { Db } from '../../src/lib/prisma.js';
import { AgingService } from '../../src/services/agingService.js';
import { fixedClock } from '../../src/lib/clock.js';
import { refreshBusinessMetrics } from '../../src/observability/businessMetrics.js';
import { auth, buildTestApp, createAction, createDealership, createUser, createVehicle, NOW, resetDb, tokenFor } from '../helpers/testApp.js';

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

describe('health, metrics, request ids and docs (§7)', () => {
  it('liveness and readiness (DB reachable + migrations applied)', async () => {
    expect((await app.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({ status: 'ok' });
    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({ status: 'ready', checks: { database: 'ok', migrations: 'ok' } });
  });

  it('echoes a valid caller X-Request-Id and puts it in error envelopes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/vehicles', headers: { 'x-request-id': 'support-ticket-42' } });
    expect(res.headers['x-request-id']).toBe('support-ticket-42');
    expect(res.json().error.requestId).toBe('support-ticket-42');
    const unsafe = await app.inject({ method: 'GET', url: '/healthz', headers: { 'x-request-id': 'bad id with spaces' } });
    expect(unsafe.headers['x-request-id']).not.toBe('bad id with spaces');
  });

  it('exposes RED metrics labelled by route template, and business counters', async () => {
    const d = await createDealership(db);
    const user = await createUser(db, d.id);
    const v = await createVehicle(db, d.id, { daysInStock: 100 });
    await app.inject({ method: 'GET', url: `/api/v1/vehicles/${v.id}`, headers: auth(tokenFor(app, user)) });

    const text = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    expect(text).toContain('http_server_requests_total{route="/api/v1/vehicles/:id",method="GET",status="200"} 1');
    expect(text).toContain('recommendations_shown_total{rule="RULE-3"} 1');
  });

  it('times every SQL query into db_query_duration_seconds', async () => {
    const metrics = createMetrics({ collectDefaults: false });
    const instrumented = createPrisma(inject('databaseUrl'), { metrics });
    try {
      await instrumented.$queryRaw`SELECT 1`;
      const text = await metrics.registry.metrics();
      expect(text).toMatch(/db_query_duration_seconds_count\{operation="SELECT"\} [1-9]/);
    } finally {
      await instrumented.$disconnect();
    }
  });

  it('business gauges: aging stock, aging without a plan, last import time per dealership', async () => {
    const d = await createDealership(db, { code: 'GAU', lastSyncedAt: new Date('2026-11-26T11:00:00Z') });
    const user = await createUser(db, d.id);
    await createVehicle(db, d.id, { daysInStock: 10 });
    await createVehicle(db, d.id, { daysInStock: 95 });
    const planned = await createVehicle(db, d.id, { daysInStock: 150 });
    await createAction(db, planned.id, user.id, 'HOLD', new Date('2026-11-20T10:00:00Z'));
    await createVehicle(db, d.id, { daysInStock: 200, status: 'SOLD', soldAt: '2026-11-01' });

    const metrics = createMetrics({ collectDefaults: false });
    await refreshBusinessMetrics(db, new AgingService(fixedClock(NOW), 90), metrics);
    const text = await metrics.registry.metrics();
    expect(text).toContain('inventory_vehicles{dealership="GAU",aging="true"} 2');
    expect(text).toContain('inventory_vehicles{dealership="GAU",aging="false"} 1');
    expect(text).toContain('aging_vehicles_without_action{dealership="GAU"} 1');
    expect(text).toContain(`import_last_success_timestamp{dealership="GAU"} ${Date.parse('2026-11-26T11:00:00Z') / 1000}`);
  });

  it('returns 404 in the standard envelope for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toMatchObject({ code: 'NOT_FOUND', requestId: expect.any(String) });
  });

  it('dev login issues a token scoped to the user’s dealership; unknown users are rejected', async () => {
    const d = await createDealership(db, { code: 'LDN' });
    const user = await createUser(db, d.id, 'VIEWER');
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-login', payload: { email: user.email } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ role: 'VIEWER', dealership: { id: d.id, code: 'LDN' } });
    const me = await app.inject({ method: 'GET', url: '/api/v1/inventory/summary', headers: auth(res.json().accessToken) });
    expect(me.statusCode).toBe(200);
    const unknown = await app.inject({ method: 'POST', url: '/api/v1/auth/dev-login', payload: { email: 'nobody@example.com' } });
    expect(unknown.statusCode).toBe(401);
  });

  it('accepts frontend telemetry (errors + web vitals)', async () => {
    const err = await app.inject({ method: 'POST', url: '/api/v1/telemetry/client-events', payload: { type: 'error', message: 'boom' } });
    expect(err.statusCode).toBe(202);
    const vital = await app.inject({ method: 'POST', url: '/api/v1/telemetry/client-events', payload: { type: 'web-vital', name: 'LCP', value: 1800 } });
    expect(vital.statusCode).toBe(202);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/telemetry/client-events', payload: { type: 'web-vital', name: 'XYZ', value: 1 } });
    expect(bad.statusCode).toBe(400);
  });

  it('serves an OpenAPI 3.1 document generated from the route schemas', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/docs/json' })).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(['/api/v1/vehicles', '/api/v1/vehicles/{id}/actions', '/api/v1/inventory/summary', '/api/v1/insights/attention']),
    );
  });
});
