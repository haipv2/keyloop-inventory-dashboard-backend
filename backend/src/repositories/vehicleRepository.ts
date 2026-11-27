import { Prisma, type ActionSource, type ActionType, type VehicleStatus } from '@prisma/client';
import type { Db } from '../lib/prisma.js';
import type { LocalDate } from '../lib/dates.js';

/**
 * Vehicle reads. EVERY query takes `dealershipId` as its first argument and filters by it — tenant
 * isolation lives here, in the repository layer, not in the routes (§3 Auth & tenancy guard, §8).
 *
 * Raw SQL is used for list / aggregate queries (§3 Repository layer): `days_in_stock` is computed by the
 * database from `stocked_at` and the dealership-local `today` passed in as a parameter (§3.1).
 */

export const LIVE_STATUSES: VehicleStatus[] = ['IN_STOCK', 'RESERVED'];

export const SORT_FIELDS = ['daysInStock', 'listPrice', 'modelYear', 'mileage', 'make'] as const;
export type SortField = (typeof SORT_FIELDS)[number];
export type SortDirection = 'asc' | 'desc';

export interface VehicleListFilter {
  statuses: VehicleStatus[];
  make?: string;
  model?: string;
  /** stocked_at <= value */
  stockedOnOrBefore?: LocalDate;
  /** stocked_at >= value */
  stockedOnOrAfter?: LocalDate;
  /** aging only: stocked_at < value */
  stockedBefore?: LocalDate;
  /** VIN / stock-number search (case-insensitive substring) */
  q?: string;
}

export interface VehicleRow {
  id: string;
  dmsStockId: string;
  stockNumber: string;
  vin: string;
  make: string;
  model: string;
  trim: string | null;
  modelYear: number;
  mileage: number;
  color: string | null;
  listPrice: number;
  stockedAt: LocalDate;
  soldAt: LocalDate | null;
  status: VehicleStatus;
  daysInStock: number;
  updatedAt: Date;
  latestAction: LatestActionRow | null;
}

export interface LatestActionRow {
  id: string;
  actionType: ActionType;
  note: string | null;
  source: ActionSource;
  ruleId: string | null;
  createdAt: Date;
  createdById: string;
  createdByName: string;
}

interface RawVehicleRow {
  id: string;
  dms_stock_id: string;
  stock_number: string;
  vin: string;
  make: string;
  model: string;
  trim: string | null;
  model_year: number;
  mileage: number;
  color: string | null;
  list_price: Prisma.Decimal;
  stocked_at: Date;
  sold_at: Date | null;
  status: VehicleStatus;
  days_in_stock: number;
  updated_at: Date;
  la_id: string | null;
  la_action_type: ActionType | null;
  la_note: string | null;
  la_source: ActionSource | null;
  la_rule_id: string | null;
  la_created_at: Date | null;
  la_created_by: string | null;
  la_created_by_name: string | null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function mapRow(r: RawVehicleRow): VehicleRow {
  return {
    id: r.id,
    dmsStockId: r.dms_stock_id,
    stockNumber: r.stock_number,
    vin: r.vin,
    make: r.make,
    model: r.model,
    trim: r.trim,
    modelYear: r.model_year,
    mileage: r.mileage,
    color: r.color,
    listPrice: Number(r.list_price),
    stockedAt: iso(r.stocked_at),
    soldAt: r.sold_at ? iso(r.sold_at) : null,
    status: r.status,
    daysInStock: Number(r.days_in_stock),
    updatedAt: r.updated_at,
    latestAction: r.la_id
      ? {
          id: r.la_id,
          actionType: r.la_action_type!,
          note: r.la_note,
          source: r.la_source!,
          ruleId: r.la_rule_id,
          createdAt: r.la_created_at!,
          createdById: r.la_created_by!,
          createdByName: r.la_created_by_name ?? 'Unknown',
        }
      : null,
  };
}

/** For a SOLD vehicle, "days in stock" stops at the sale date. Never negative. */
const daysInStockSql = (today: LocalDate) =>
  Prisma.sql`GREATEST(0, COALESCE(v.sold_at, ${today}::date) - v.stocked_at)::int`;

const SELECT_VEHICLE = (today: LocalDate) => Prisma.sql`
  SELECT v.id, v.dms_stock_id, v.stock_number, v.vin, v.make, v.model, v.trim, v.model_year, v.mileage,
         v.color, v.list_price, v.stocked_at, v.sold_at, v.status, v.updated_at,
         ${daysInStockSql(today)} AS days_in_stock,
         a.id AS la_id, a.action_type AS la_action_type, a.note AS la_note, a.source AS la_source,
         a.rule_id AS la_rule_id, a.created_at AS la_created_at, a.created_by AS la_created_by,
         u.display_name AS la_created_by_name
  FROM vehicles v
  LEFT JOIN vehicle_actions a ON a.id = v.latest_action_id
  LEFT JOIN app_users u ON u.id = a.created_by`;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function whereClause(dealershipId: string, f: VehicleListFilter): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`v.dealership_id = ${dealershipId}::uuid`,
    Prisma.sql`v.status::text = ANY(${f.statuses as string[]}::text[])`,
  ];
  if (f.make) parts.push(Prisma.sql`v.make = ${f.make}`);
  if (f.model) parts.push(Prisma.sql`v.model = ${f.model}`);
  if (f.stockedOnOrBefore) parts.push(Prisma.sql`v.stocked_at <= ${f.stockedOnOrBefore}::date`);
  if (f.stockedOnOrAfter) parts.push(Prisma.sql`v.stocked_at >= ${f.stockedOnOrAfter}::date`);
  if (f.stockedBefore) parts.push(Prisma.sql`v.stocked_at < ${f.stockedBefore}::date`);
  if (f.q) {
    const pattern = `%${escapeLike(f.q)}%`;
    parts.push(Prisma.sql`(v.vin ILIKE ${pattern} OR v.stock_number ILIKE ${pattern})`);
  }
  return Prisma.join(parts, ' AND ');
}

/** Whitelisted ORDER BY (never interpolate user input into SQL, §8). Ties broken by id for stable paging. */
function orderBy(field: SortField, dir: SortDirection): Prisma.Sql {
  const d = dir === 'asc' ? 'ASC' : 'DESC';
  // More days in stock = earlier stocked_at, so the direction is inverted on the column.
  const inverse = dir === 'asc' ? 'DESC' : 'ASC';
  switch (field) {
    case 'daysInStock':
      return Prisma.raw(`v.stocked_at ${inverse}, v.id ASC`);
    case 'listPrice':
      return Prisma.raw(`v.list_price ${d}, v.id ASC`);
    case 'modelYear':
      return Prisma.raw(`v.model_year ${d}, v.id ASC`);
    case 'mileage':
      return Prisma.raw(`v.mileage ${d}, v.id ASC`);
    case 'make':
      return Prisma.raw(`v.make ${d}, v.model ${d}, v.id ASC`);
  }
}

export class VehicleRepository {
  constructor(private readonly db: Db) {}

  async list(
    dealershipId: string,
    today: LocalDate,
    filter: VehicleListFilter,
    sort: { field: SortField; direction: SortDirection },
    page: { offset: number; limit: number },
  ): Promise<{ rows: VehicleRow[]; total: number }> {
    const where = whereClause(dealershipId, filter);
    const [rows, count] = await Promise.all([
      this.db.$queryRaw<RawVehicleRow[]>`
        ${SELECT_VEHICLE(today)}
        WHERE ${where}
        ORDER BY ${orderBy(sort.field, sort.direction)}
        LIMIT ${page.limit} OFFSET ${page.offset}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM vehicles v WHERE ${where}`,
    ]);
    return { rows: rows.map(mapRow), total: count[0]?.total ?? 0 };
  }

  async findById(dealershipId: string, id: string, today: LocalDate): Promise<VehicleRow | null> {
    const rows = await this.db.$queryRaw<RawVehicleRow[]>`
      ${SELECT_VEHICLE(today)}
      WHERE v.dealership_id = ${dealershipId}::uuid AND v.id = ${id}::uuid`;
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Live vehicles stocked on or before `stockedOnOrBefore` — the candidate set for the attention queue. */
  async listLiveStockedOnOrBefore(dealershipId: string, today: LocalDate, stockedOnOrBefore: LocalDate) {
    const rows = await this.db.$queryRaw<RawVehicleRow[]>`
      ${SELECT_VEHICLE(today)}
      WHERE v.dealership_id = ${dealershipId}::uuid
        AND v.status::text = ANY(${LIVE_STATUSES as string[]}::text[])
        AND v.stocked_at <= ${stockedOnOrBefore}::date`;
    return rows.map(mapRow);
  }

  async facets(dealershipId: string, statuses: VehicleStatus[] = LIVE_STATUSES) {
    return this.db.$queryRaw<{ make: string; model: string; count: number }[]>`
      SELECT make, model, count(*)::int AS count
      FROM vehicles v
      WHERE v.dealership_id = ${dealershipId}::uuid AND v.status::text = ANY(${statuses as string[]}::text[])
      GROUP BY make, model
      ORDER BY make, model`;
  }

  /** KPI aggregate (R2 + I2) — computed live so it is always consistent with the list (§9.1). */
  async summary(
    dealershipId: string,
    today: LocalDate,
    agingCutoff: LocalDate,
    cost: { floorplanRatePct: number; dailyOverhead: number },
  ) {
    const days = Prisma.sql`GREATEST(0, ${today}::date - v.stocked_at)`;
    const rows = await this.db.$queryRaw<
      {
        total: number;
        aging: number;
        aging_without_action: number;
        avg_days: number | null;
        b0_30: number;
        b31_60: number;
        b61_90: number;
        b90_plus: number;
        aging_holding_cost: number | null;
        total_holding_cost: number | null;
      }[]
    >`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE v.stocked_at < ${agingCutoff}::date)::int AS aging,
             count(*) FILTER (WHERE v.stocked_at < ${agingCutoff}::date AND v.latest_action_id IS NULL)::int
               AS aging_without_action,
             avg(${days})::float AS avg_days,
             count(*) FILTER (WHERE ${days} <= 30)::int AS b0_30,
             count(*) FILTER (WHERE ${days} BETWEEN 31 AND 60)::int AS b31_60,
             count(*) FILTER (WHERE ${days} BETWEEN 61 AND 90)::int AS b61_90,
             count(*) FILTER (WHERE ${days} > 90)::int AS b90_plus,
             sum(${days} * (v.list_price * ${cost.floorplanRatePct}::numeric / 100 / 365 + ${cost.dailyOverhead}::numeric))
               FILTER (WHERE v.stocked_at < ${agingCutoff}::date)::float AS aging_holding_cost,
             sum(${days} * (v.list_price * ${cost.floorplanRatePct}::numeric / 100 / 365 + ${cost.dailyOverhead}::numeric))::float
               AS total_holding_cost
      FROM vehicles v
      WHERE v.dealership_id = ${dealershipId}::uuid
        AND v.status::text = ANY(${LIVE_STATUSES as string[]}::text[])`;
    return rows[0]!;
  }
}
