import { randomUUID } from 'node:crypto';
import type { ActionType, UserRole, VehicleStatus } from '@prisma/client';
import { inject } from 'vitest';
import { buildApp, type App } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { fixedClock } from '../../src/lib/clock.js';
import { addDays, fromLocalDate, type LocalDate } from '../../src/lib/dates.js';
import { createPrisma, type Db } from '../../src/lib/prisma.js';
import { createMetrics } from '../../src/observability/metrics.js';

/** All integration tests run at a fixed instant: 2026-11-26 12:00 UTC (a Thursday). */
export const NOW = '2026-11-26T12:00:00Z';
export const TODAY: LocalDate = '2026-11-26';

let sharedDb: Db | undefined;

export function testDb(): Db {
  sharedDb ??= createPrisma(inject('databaseUrl'));
  return sharedDb;
}

export async function resetDb(db: Db = testDb()) {
  // TRUNCATE bypasses the append-only row trigger on vehicle_actions (by design: tests and --reset only).
  await db.$executeRawUnsafe(
    'TRUNCATE vehicle_actions, vehicles, model_benchmarks, app_users, dealerships RESTART IDENTITY CASCADE',
  );
}

export async function buildTestApp(opts: { now?: string } = {}): Promise<{ app: App; db: Db; metrics: ReturnType<typeof createMetrics> }> {
  const db = testDb();
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: inject('databaseUrl'),
    JWT_SECRET: 'integration-test-secret-0123456789abcdef',
    AUTH_DEV_LOGIN_ENABLED: 'true',
    AGING_THRESHOLD_DAYS: '90',
  });
  const metrics = createMetrics({ collectDefaults: false });
  const app = await buildApp({ config, db, metrics, clock: fixedClock(opts.now ?? NOW), logger: false });
  await app.ready();
  return { app, db, metrics };
}

// ------------------------------------------------------------------------------------------------ fixtures

export async function createDealership(
  db: Db,
  overrides: Partial<{ code: string; name: string; timezone: string; lastSyncedAt: Date | null; floorplanRatePct: number; dailyOverhead: number }> = {},
) {
  const code = overrides.code ?? `D${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  return db.dealership.create({
    data: {
      code,
      name: overrides.name ?? `Dealer ${code}`,
      timezone: overrides.timezone ?? 'Europe/London',
      lastSyncedAt: overrides.lastSyncedAt === undefined ? new Date(NOW) : overrides.lastSyncedAt,
      floorplanRatePct: overrides.floorplanRatePct ?? 7.3,
      dailyOverhead: overrides.dailyOverhead ?? 10,
    },
  });
}

export async function createUser(db: Db, dealershipId: string, role: UserRole = 'MANAGER') {
  const id = randomUUID();
  return db.appUser.create({
    data: { id, dealershipId, role, email: `${role.toLowerCase()}-${id.slice(0, 8)}@example.com`, displayName: `${role} ${id.slice(0, 4)}` },
  });
}

let vehicleSerial = 0;

export async function createVehicle(
  db: Db,
  dealershipId: string,
  overrides: Partial<{
    daysInStock: number;
    stockedAt: LocalDate;
    make: string;
    model: string;
    listPrice: number;
    status: VehicleStatus;
    soldAt: LocalDate | null;
    vin: string;
    stockNumber: string;
    mileage: number;
    modelYear: number;
  }> = {},
) {
  const n = ++vehicleSerial;
  const stockedAt = overrides.stockedAt ?? addDays(TODAY, -(overrides.daysInStock ?? 10));
  return db.vehicle.create({
    data: {
      dealershipId,
      dmsStockId: `DMS-${n}`,
      stockNumber: overrides.stockNumber ?? `STK${String(n).padStart(5, '0')}`,
      vin: overrides.vin ?? `VIN${String(n).padStart(14, '0')}`,
      make: overrides.make ?? 'Ford',
      model: overrides.model ?? 'Focus',
      modelYear: overrides.modelYear ?? 2022,
      mileage: overrides.mileage ?? 20_000,
      listPrice: overrides.listPrice ?? 20_000,
      stockedAt: fromLocalDate(stockedAt),
      soldAt: overrides.soldAt ? fromLocalDate(overrides.soldAt) : null,
      status: overrides.status ?? 'IN_STOCK',
    },
  });
}

export async function createAction(
  db: Db,
  vehicleId: string,
  userId: string,
  actionType: ActionType,
  createdAt: Date,
) {
  const action = await db.vehicleAction.create({
    data: { vehicleId, createdBy: userId, actionType, idempotencyKey: `fx-${randomUUID()}`, createdAt },
  });
  await db.vehicle.update({ where: { id: vehicleId }, data: { latestActionId: action.id } });
  return action;
}

export function tokenFor(app: App, user: { id: string; dealershipId: string; role: UserRole }) {
  return app.signToken({ userId: user.id, dealershipId: user.dealershipId, role: user.role });
}

export const auth = (token: string) => ({ authorization: `Bearer ${token}` });
