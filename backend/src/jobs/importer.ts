import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isLocalDate, localDateInZone, type LocalDate } from '../lib/dates.js';
import type { Db } from '../lib/prisma.js';

/**
 * DMS import job (§3 Import job, §5.3). The DMS is the system of record (A6); this job upserts the feed
 * keyed by `(dealership_id, dms_stock_id)` and never edits anything else.
 *
 * Safeguards — a bad feed is the most likely way to corrupt the dashboard:
 *   - per-dealership transaction: the import either fully applies or not at all;
 *   - invalid rows are rejected individually (reported), never silently coerced;
 *   - "missing ⇒ sold" only for a COMPLETE snapshot, and aborted if it would remove more than
 *     `maxRemovalShare` (default 20 %) of live stock — a truncated / empty file cannot wipe a dealership;
 *   - `dealerships.last_synced_at` is only set on success, so the dashboard shows "Data as of …" honestly.
 */

const localDate = z.string().trim().refine(isLocalDate, 'must be a valid YYYY-MM-DD date');
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const ImportRowSchema = z
  .object({
    dms_stock_id: z.string().trim().min(1).max(64),
    stock_number: z.string().trim().min(1).max(32),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{11,17}$/, 'must be 11–17 characters, no I/O/Q'),
    make: z.string().trim().min(1).max(50),
    model: z.string().trim().min(1).max(50),
    trim: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
    model_year: z.coerce.number().int().min(1950).max(new Date().getUTCFullYear() + 2),
    mileage: z.coerce.number().int().min(0).max(2_000_000),
    color: z.preprocess(emptyToUndefined, z.string().trim().max(40).optional()),
    list_price: z.coerce.number().min(0).max(10_000_000),
    stocked_at: localDate,
    status: z.preprocess(emptyToUndefined, z.enum(['IN_STOCK', 'RESERVED', 'SOLD', 'REMOVED']).default('IN_STOCK')),
    sold_at: z.preprocess(emptyToUndefined, localDate.optional()),
  })
  .refine((r) => r.status !== 'SOLD' || !!r.sold_at, { message: 'sold_at is required for SOLD rows', path: ['sold_at'] })
  .refine((r) => !r.sold_at || r.sold_at >= r.stocked_at, { message: 'sold_at must not be before stocked_at', path: ['sold_at'] });

export type ImportRow = z.infer<typeof ImportRowSchema>;

export interface ImportOptions {
  dealershipCode: string;
  /** Raw records, e.g. from a CSV parser (column name → value). */
  records: Record<string, unknown>[];
  /** True when the feed is a full snapshot of live stock; only then are missing vehicles marked SOLD. */
  complete: boolean;
  /** Dealership-local date used as sold_at for missing vehicles; defaults to today in the dealership's timezone. */
  today?: LocalDate;
  maxRemovalShare?: number;
  now?: Date;
}

export interface RejectedRow {
  line: number;
  dmsStockId?: string;
  errors: string[];
}

export interface ImportReport {
  dealershipCode: string;
  received: number;
  upserted: number;
  rejected: RejectedRow[];
  markedSold: number;
  complete: boolean;
  durationMs: number;
}

export class ImportAbortedError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ImportAbortedError';
  }
}

const BATCH_SIZE = 500;

export function validateRecords(records: Record<string, unknown>[]) {
  const valid: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  const seen = new Set<string>();
  records.forEach((record, index) => {
    const line = index + 2; // +1 for 1-based, +1 for the CSV header row
    const parsed = ImportRowSchema.safeParse(record);
    if (!parsed.success) {
      rejected.push({
        line,
        dmsStockId: typeof record.dms_stock_id === 'string' ? record.dms_stock_id : undefined,
        errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'row'}: ${i.message}`),
      });
      return;
    }
    if (seen.has(parsed.data.dms_stock_id)) {
      rejected.push({ line, dmsStockId: parsed.data.dms_stock_id, errors: ['duplicate dms_stock_id in feed'] });
      return;
    }
    seen.add(parsed.data.dms_stock_id);
    valid.push(parsed.data);
  });
  return { valid, rejected };
}

export async function importFeed(db: Db, opts: ImportOptions): Promise<ImportReport> {
  const started = Date.now();
  const maxRemovalShare = opts.maxRemovalShare ?? 0.2;
  const dealership = await db.dealership.findUnique({ where: { code: opts.dealershipCode } });
  if (!dealership) throw new ImportAbortedError(`Unknown dealership code ${opts.dealershipCode}`, {});

  const today = opts.today ?? localDateInZone(opts.now ?? new Date(), dealership.timezone);
  const { valid, rejected } = validateRecords(opts.records);

  const markedSold = await db.$transaction(
    async (tx) => {
      // --- mass-removal guard (complete snapshots only)
      let missingIds: string[] = [];
      if (opts.complete) {
        const live = await tx.$queryRaw<{ dms_stock_id: string }[]>`
          SELECT dms_stock_id FROM vehicles
          WHERE dealership_id = ${dealership.id}::uuid AND status IN ('IN_STOCK', 'RESERVED')`;
        const inFeed = new Set(valid.map((r) => r.dms_stock_id));
        // A row that was *rejected* is still present in the feed — never treat it as sold.
        for (const r of rejected) if (r.dmsStockId) inFeed.add(r.dmsStockId.trim());
        missingIds = live.map((r) => r.dms_stock_id).filter((id) => !inFeed.has(id));
        if (live.length > 0 && missingIds.length / live.length > maxRemovalShare) {
          throw new ImportAbortedError(
            `Import aborted: feed would remove ${missingIds.length} of ${live.length} live vehicles ` +
              `(${Math.round((missingIds.length / live.length) * 100)} % > ${Math.round(maxRemovalShare * 100)} % limit). ` +
              'Is the file truncated? Re-run with a larger --max-removal-share if this is intended.',
            { live: live.length, missing: missingIds.length, maxRemovalShare },
          );
        }
      }

      // --- batched upsert
      for (let i = 0; i < valid.length; i += BATCH_SIZE) {
        const batch = valid.slice(i, i + BATCH_SIZE);
        const values = batch.map(
          (r) => Prisma.sql`(
            gen_random_uuid(), ${dealership.id}::uuid, ${r.dms_stock_id}, ${r.stock_number}, ${r.vin}, ${r.make},
            ${r.model}, ${r.trim ?? null}, ${r.model_year}, ${r.mileage}, ${r.color ?? null},
            ${r.list_price}::numeric, ${r.stocked_at}::date, ${r.sold_at ?? null}::date,
            ${r.status}::"VehicleStatus", now()
          )`,
        );
        await tx.$executeRaw`
          INSERT INTO vehicles (id, dealership_id, dms_stock_id, stock_number, vin, make, model, trim, model_year,
                                mileage, color, list_price, stocked_at, sold_at, status, updated_at)
          VALUES ${Prisma.join(values)}
          ON CONFLICT (dealership_id, dms_stock_id) DO UPDATE SET
            stock_number = EXCLUDED.stock_number, vin = EXCLUDED.vin, make = EXCLUDED.make, model = EXCLUDED.model,
            trim = EXCLUDED.trim, model_year = EXCLUDED.model_year, mileage = EXCLUDED.mileage,
            color = EXCLUDED.color, list_price = EXCLUDED.list_price, stocked_at = EXCLUDED.stocked_at,
            sold_at = EXCLUDED.sold_at, status = EXCLUDED.status, updated_at = now()`;
      }

      // --- missing from a complete snapshot ⇒ sold today
      let sold = 0;
      if (opts.complete && missingIds.length > 0) {
        sold = await tx.$executeRaw`
          UPDATE vehicles SET status = 'SOLD', sold_at = GREATEST(${today}::date, stocked_at), updated_at = now()
          WHERE dealership_id = ${dealership.id}::uuid AND status IN ('IN_STOCK', 'RESERVED')
            AND dms_stock_id = ANY(${missingIds}::text[])`;
      }

      await tx.dealership.update({ where: { id: dealership.id }, data: { lastSyncedAt: opts.now ?? new Date() } });
      return sold;
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  return {
    dealershipCode: opts.dealershipCode,
    received: opts.records.length,
    upserted: valid.length,
    rejected,
    markedSold,
    complete: opts.complete,
    durationMs: Date.now() - started,
  };
}
