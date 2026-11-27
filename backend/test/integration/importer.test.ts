import { beforeEach, describe, expect, it } from 'vitest';
import { ImportAbortedError, importFeed } from '../../src/jobs/importer.js';
import { createDealership, createVehicle, NOW, resetDb, testDb, TODAY } from '../helpers/testApp.js';

const db = testDb();

beforeEach(async () => {
  await resetDb(db);
});

const record = (id: string, overrides: Record<string, unknown> = {}) => ({
  dms_stock_id: id,
  stock_number: `S-${id}`,
  vin: 'WF0XXXGCDX1234567',
  make: 'Ford',
  model: 'Focus',
  model_year: '2023',
  mileage: '1000',
  list_price: '17000',
  stocked_at: '2026-10-01',
  ...overrides,
});

describe('DMS import job (§5.3)', () => {
  it('upserts by (dealership, dms_stock_id): inserts new, updates existing, records last_synced_at', async () => {
    const d = await createDealership(db, { code: 'LDN', lastSyncedAt: null });
    const first = await importFeed(db, { dealershipCode: 'LDN', records: [record('A'), record('B')], complete: true, now: new Date(NOW) });
    expect(first).toMatchObject({ received: 2, upserted: 2, rejected: [], markedSold: 0 });

    await importFeed(db, { dealershipCode: 'LDN', records: [record('A', { list_price: '15500' }), record('B')], complete: true });
    const vehicles = await db.vehicle.findMany({ where: { dealershipId: d.id }, orderBy: { dmsStockId: 'asc' } });
    expect(vehicles).toHaveLength(2);
    expect(Number(vehicles[0]!.listPrice)).toBe(15500);
    expect((await db.dealership.findUniqueOrThrow({ where: { id: d.id } })).lastSyncedAt).not.toBeNull();
  });

  it('rejects invalid rows individually while the rest of the feed still applies', async () => {
    await createDealership(db, { code: 'LDN' });
    const report = await importFeed(db, {
      dealershipCode: 'LDN',
      records: [record('A'), record('B', { vin: 'BAD' }), record('C', { list_price: 'abc' })],
      complete: false,
    });
    expect(report.upserted).toBe(1);
    expect(report.rejected.map((r) => r.dmsStockId)).toEqual(['B', 'C']);
    expect(await db.vehicle.count()).toBe(1);
  });

  it('marks live vehicles missing from a COMPLETE snapshot as SOLD today', async () => {
    const d = await createDealership(db, { code: 'LDN', timezone: 'Europe/London' });
    const records = Array.from({ length: 10 }, (_, i) => record(`V${i}`));
    await importFeed(db, { dealershipCode: 'LDN', records, complete: true });
    const report = await importFeed(db, { dealershipCode: 'LDN', records: records.slice(1), complete: true, today: TODAY });
    expect(report.markedSold).toBe(1);
    const gone = await db.vehicle.findFirstOrThrow({ where: { dealershipId: d.id, dmsStockId: 'V0' } });
    expect(gone.status).toBe('SOLD');
    expect(gone.soldAt?.toISOString().slice(0, 10)).toBe(TODAY);
  });

  it('never marks anything sold from a PARTIAL feed', async () => {
    await createDealership(db, { code: 'LDN' });
    await importFeed(db, { dealershipCode: 'LDN', records: [record('A'), record('B')], complete: true });
    const report = await importFeed(db, { dealershipCode: 'LDN', records: [record('C')], complete: false });
    expect(report.markedSold).toBe(0);
    expect(await db.vehicle.count({ where: { status: 'IN_STOCK' } })).toBe(3);
  });

  it('mass-removal guard: aborts a truncated feed and applies NOTHING (not even last_synced_at)', async () => {
    const d = await createDealership(db, { code: 'LDN', lastSyncedAt: new Date('2026-11-25T08:00:00Z') });
    for (let i = 0; i < 10; i++) await createVehicle(db, d.id);
    const truncated = [record('NEW-1', { list_price: '9999' })];

    await expect(importFeed(db, { dealershipCode: 'LDN', records: truncated, complete: true })).rejects.toBeInstanceOf(ImportAbortedError);
    expect(await db.vehicle.count({ where: { status: 'IN_STOCK' } })).toBe(10);
    expect(await db.vehicle.count({ where: { dmsStockId: 'NEW-1' } })).toBe(0);
    const after = await db.dealership.findUniqueOrThrow({ where: { id: d.id } });
    expect(after.lastSyncedAt?.toISOString()).toBe('2026-11-25T08:00:00.000Z');
  });

  it('an empty complete feed cannot wipe a dealership', async () => {
    const d = await createDealership(db, { code: 'LDN' });
    await createVehicle(db, d.id);
    await expect(importFeed(db, { dealershipCode: 'LDN', records: [], complete: true })).rejects.toThrow(/aborted/);
    expect(await db.vehicle.count({ where: { status: 'IN_STOCK' } })).toBe(1);
  });

  it('a rejected row is not mistaken for a sold vehicle', async () => {
    await createDealership(db, { code: 'LDN' });
    await importFeed(db, { dealershipCode: 'LDN', records: [record('A'), record('B')], complete: true });
    const report = await importFeed(db, { dealershipCode: 'LDN', records: [record('A'), record('B', { vin: 'BAD' })], complete: true });
    expect(report.markedSold).toBe(0);
    expect(await db.vehicle.count({ where: { status: 'IN_STOCK' } })).toBe(2);
  });

  it('fails for an unknown dealership', async () => {
    await expect(importFeed(db, { dealershipCode: 'NOPE', records: [record('A')], complete: true })).rejects.toThrow(/Unknown dealership/);
  });
});
