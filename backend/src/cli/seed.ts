/**
 * Demo data seeder:  npm run db:seed  [-- --reset]
 *
 * Generates a FICTIONAL dealer group ("Northgate Motor Group", 3 rooftops) with live stock spread across all
 * risk tiers, 12 months of sales history (so benchmarks and RULE-2 transfers have data), and action history
 * (so action-effectiveness has outcomes). Dates are relative to "today", so the demo looks right whenever it
 * is run. Deterministic PRNG → same shape on every run.
 *
 * Idempotent: does nothing if dealerships already exist, unless --reset is passed (which TRUNCATEs — the
 * append-only trigger on vehicle_actions blocks row DELETEs, TRUNCATE is the deliberate escape hatch).
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { ActionType, Prisma, VehicleStatus } from '@prisma/client';
import { computeBenchmarks } from '../jobs/benchmarks.js';
import { addDays, fromLocalDate, localDateInZone, type LocalDate } from '../lib/dates.js';
import { createPrisma } from '../lib/prisma.js';

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261126);
const between = (min: number, max: number) => Math.floor(min + rand() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

const CATALOGUE = [
  { make: 'Ford', model: 'Fiesta', price: 12500, days: 28 },
  { make: 'Ford', model: 'Focus', price: 16500, days: 34 },
  { make: 'Ford', model: 'Kuga', price: 24500, days: 45 },
  { make: 'Volkswagen', model: 'Polo', price: 14500, days: 30 },
  { make: 'Volkswagen', model: 'Golf', price: 19500, days: 32 },
  { make: 'Volkswagen', model: 'Tiguan', price: 27500, days: 48 },
  { make: 'Toyota', model: 'Yaris', price: 15500, days: 26 },
  { make: 'Toyota', model: 'Corolla', price: 21000, days: 31 },
  { make: 'Toyota', model: 'RAV4', price: 30500, days: 42 },
  { make: 'BMW', model: '3 Series', price: 32500, days: 50 },
  { make: 'BMW', model: 'X5', price: 52000, days: 70 },
  { make: 'Audi', model: 'A3', price: 25500, days: 38 },
  { make: 'Audi', model: 'Q5', price: 40500, days: 58 },
  { make: 'Nissan', model: 'Qashqai', price: 22500, days: 36 },
  { make: 'Nissan', model: 'Leaf', price: 18500, days: 64 },
  { make: 'Kia', model: 'Sportage', price: 25000, days: 40 },
] as const;

const TRIMS = ['Base', 'SE', 'Sport', 'Titanium', 'Premium', 'S Line', 'GT Line'];
const COLOURS = ['Black', 'White', 'Silver', 'Grey', 'Blue', 'Red', 'Green'];
const VIN_CHARS = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789';

const DEALERSHIPS = [
  // speed < 1 = this rooftop sells that make faster than the catalogue norm (drives RULE-2 transfers).
  { code: 'LDN', name: 'Northgate Motors London', speed: { Ford: 1.5, BMW: 0.8 } as Record<string, number>, floorplan: 6.5, overhead: 9 },
  { code: 'MAN', name: 'Northgate Motors Manchester', speed: { Ford: 0.55, Nissan: 0.7 } as Record<string, number>, floorplan: 6.0, overhead: 7.5 },
  { code: 'LDS', name: 'Northgate Motors Leeds', speed: { Volkswagen: 0.6, BMW: 1.4 } as Record<string, number>, floorplan: 6.25, overhead: 8 },
];

const ACTION_TYPES: ActionType[] = ['PRICE_REDUCTION_PLANNED', 'PROMOTION', 'TRANSFER_TO_BRANCH', 'SEND_TO_AUCTION', 'HOLD'];

const vin = () => Array.from({ length: 17 }, () => pick(VIN_CHARS.split(''))).join('');
const at10 = (d: LocalDate) => new Date(`${d}T10:00:00Z`);

async function main() {
  const { values } = parseArgs({ options: { reset: { type: 'boolean', default: false } } });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const db = createPrisma(databaseUrl);

  try {
    if (values.reset) {
      await db.$executeRawUnsafe(
        'TRUNCATE vehicle_actions, vehicles, model_benchmarks, app_users, dealerships RESTART IDENTITY CASCADE',
      );
    } else if ((await db.dealership.count()) > 0) {
      console.log('Seed skipped: data already present (run with --reset to recreate).');
      return;
    }

    const today = localDateInZone(new Date(), 'Europe/London');
    const vehicles: Prisma.VehicleCreateManyInput[] = [];
    const actions: Prisma.VehicleActionCreateManyInput[] = [];
    let serial = 1;

    for (const d of DEALERSHIPS) {
      const dealership = await db.dealership.create({
        data: {
          code: d.code,
          name: d.name,
          timezone: 'Europe/London',
          floorplanRatePct: d.floorplan,
          dailyOverhead: d.overhead,
          lastSyncedAt: new Date(),
        },
      });
      const lc = d.code.toLowerCase();
      const manager = await db.appUser.create({
        data: { dealershipId: dealership.id, email: `manager.${lc}@example.com`, displayName: `${d.code} Manager`, role: 'MANAGER' },
      });
      await db.appUser.create({
        data: { dealershipId: dealership.id, email: `viewer.${lc}@example.com`, displayName: `${d.code} Viewer`, role: 'VIEWER' },
      });

      const newVehicle = (status: VehicleStatus, stockedAt: LocalDate, soldAt: LocalDate | null) => {
        const spec = pick(CATALOGUE);
        const n = serial++;
        const id = randomUUID();
        vehicles.push({
          id,
          dealershipId: dealership.id,
          dmsStockId: `${d.code}-${String(n).padStart(6, '0')}`,
          stockNumber: `${d.code}${String(n).padStart(5, '0')}`,
          vin: vin(),
          make: spec.make,
          model: spec.model,
          trim: pick(TRIMS),
          modelYear: between(2018, 2026),
          mileage: between(50, 90_000),
          color: pick(COLOURS),
          listPrice: Math.round((spec.price * (0.8 + rand() * 0.4)) / 50) * 50,
          stockedAt: fromLocalDate(stockedAt),
          soldAt: soldAt ? fromLocalDate(soldAt) : null,
          status,
        });
        return { id, spec };
      };
      const addAction = (vehicleId: string, actionType: ActionType, on: LocalDate, note: string | null, ruleId?: string) =>
        actions.push({
          id: randomUUID(),
          vehicleId,
          createdBy: manager.id,
          actionType,
          note,
          idempotencyKey: `seed-${randomUUID()}`,
          source: ruleId ? 'SUGGESTED' : 'MANUAL',
          ruleId: ruleId ?? null,
          createdAt: at10(on),
        });

      // ---- 12 months of sales history (benchmarks + action outcomes)
      for (let i = 0; i < 320; i++) {
        const soldAt = addDays(today, -between(1, 360));
        const placeholder = newVehicle('SOLD', soldAt, soldAt);
        const factor = d.speed[placeholder.spec.make] ?? 1;
        const daysToSell = Math.max(3, Math.round(placeholder.spec.days * factor * (0.5 + rand() * 1.1)));
        const stockedAt = addDays(soldAt, -daysToSell);
        const row = vehicles[vehicles.length - 1]!;
        row.stockedAt = fromLocalDate(stockedAt);
        if (daysToSell > 45 && rand() < 0.6) {
          const actionDay = addDays(stockedAt, between(Math.floor(daysToSell * 0.4), daysToSell - 1));
          addAction(placeholder.id, pick(ACTION_TYPES), actionDay, null);
        }
      }

      // ---- live stock across all tiers
      for (let i = 0; i < 180; i++) {
        const r = rand();
        const days = r < 0.35 ? between(0, 30) : r < 0.55 ? between(31, 60) : r < 0.75 ? between(61, 90) : between(91, 200);
        const status: VehicleStatus = rand() < 0.08 ? 'RESERVED' : 'IN_STOCK';
        const { id } = newVehicle(status, addDays(today, -days), null);
        if (days > 120 && rand() < 0.5) {
          addAction(id, 'PRICE_REDUCTION_PLANNED', addDays(today, -between(15, 40)), 'Reduce by £500 to match market', 'RULE-3');
        } else if (days > 90 && rand() < 0.35) {
          addAction(id, pick(['PROMOTION', 'HOLD'] as const), addDays(today, -between(1, 30)), 'Feature in weekend promotion');
        } else if (days > 60 && rand() < 0.15) {
          addAction(id, 'PROMOTION', addDays(today, -between(1, 10)), null);
        }
      }
    }

    await db.vehicle.createMany({ data: vehicles });
    await db.vehicleAction.createMany({ data: actions });
    await db.$executeRaw`
      UPDATE vehicles v SET latest_action_id = la.id
      FROM (SELECT DISTINCT ON (vehicle_id) id, vehicle_id FROM vehicle_actions ORDER BY vehicle_id, created_at DESC) la
      WHERE la.vehicle_id = v.id`;
    const bench = await computeBenchmarks(db, { today });

    console.log(
      `Seeded ${DEALERSHIPS.length} dealerships, ${vehicles.length} vehicles, ${actions.length} actions, ` +
        `${bench.rows} benchmarks.\nLogin (dev): manager.ldn@example.com | viewer.ldn@example.com | manager.man@example.com | manager.lds@example.com`,
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
