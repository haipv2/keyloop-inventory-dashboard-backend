import type { VehicleStatus } from '@prisma/client';
import { trace } from '@opentelemetry/api';
import { ageBucket, type AgingService } from '../domain/aging.js';
import type { VehicleInsight } from '../domain/insights.js';
import { NotFoundError } from '../lib/errors.js';
import type { DealershipRepository, DealershipSettings } from '../repositories/dealershipRepository.js';
import {
  LIVE_STATUSES,
  type SortDirection,
  type SortField,
  type VehicleListFilter,
  type VehicleRepository,
  type VehicleRow,
} from '../repositories/vehicleRepository.js';
import type { InsightsService } from './insightsService.js';

const tracer = trace.getTracer('inventory-api');

export interface ListVehiclesQuery {
  make?: string;
  model?: string;
  minAgeDays?: number;
  maxAgeDays?: number;
  aging?: boolean;
  status?: VehicleStatus[];
  q?: string;
  sort: { field: SortField; direction: SortDirection };
  page: number;
  pageSize: number;
}

export interface EnrichedVehicle {
  vehicle: VehicleRow;
  isAging: boolean;
  ageBucket: ReturnType<typeof ageBucket>;
  insight: VehicleInsight | null;
}

/** InventoryService (R1) + AgingService-backed summary (R2). */
export class InventoryService {
  constructor(
    private readonly deps: {
      vehicles: VehicleRepository;
      dealerships: DealershipRepository;
      aging: AgingService;
      insights: InsightsService;
      staleSyncMinutes: number;
      clockNow: () => Date;
    },
  ) {}

  async list(dealershipId: string, query: ListVehiclesQuery) {
    return tracer.startActiveSpan('InventoryService.list', async (span) => {
      try {
        const dealership = await this.requireDealership(dealershipId);
        const { today, agingCutoff } = this.deps.aging.window(dealership.timezone);
        const bounds = this.deps.aging.stockedAtBounds(today, query.minAgeDays, query.maxAgeDays);

        let statuses = query.status?.length ? query.status : LIVE_STATUSES;
        if (query.aging) {
          // "Aging" is a property of live stock only (A2): sold / removed vehicles are never aging.
          statuses = statuses.filter((s) => LIVE_STATUSES.includes(s));
        }

        const filter: VehicleListFilter = {
          statuses,
          make: query.make,
          model: query.model,
          q: query.q,
          ...bounds,
          ...(query.aging ? { stockedBefore: agingCutoff } : {}),
        };

        const { rows, total } =
          statuses.length === 0
            ? { rows: [], total: 0 }
            : await this.deps.vehicles.list(dealershipId, today, filter, query.sort, {
                offset: (query.page - 1) * query.pageSize,
                limit: query.pageSize,
              });
        const data = await this.enrich(dealership, today, rows);
        span.setAttributes({
          'dealership.id': dealershipId,
          'filter.count': Object.values(filter).filter((v) => v !== undefined).length,
          'result.count': rows.length,
        });
        return { data, page: query.page, pageSize: query.pageSize, total, currency: dealership.currency };
      } finally {
        span.end();
      }
    });
  }

  async get(dealershipId: string, vehicleId: string) {
    const dealership = await this.requireDealership(dealershipId);
    const today = this.deps.aging.today(dealership.timezone);
    const row = await this.deps.vehicles.findById(dealershipId, vehicleId, today);
    if (!row) throw new NotFoundError('Vehicle');
    const [enriched] = await this.enrich(dealership, today, [row]);
    return { vehicle: enriched!, currency: dealership.currency };
  }

  async facets(dealershipId: string) {
    const rows = await this.deps.vehicles.facets(dealershipId);
    const makes = new Map<string, { make: string; count: number; models: { model: string; count: number }[] }>();
    for (const r of rows) {
      const entry = makes.get(r.make) ?? { make: r.make, count: 0, models: [] };
      entry.count += r.count;
      entry.models.push({ model: r.model, count: r.count });
      makes.set(r.make, entry);
    }
    return { makes: [...makes.values()] };
  }

  async summary(dealershipId: string) {
    return tracer.startActiveSpan('AgingService.summary', async (span) => {
      try {
        const dealership = await this.requireDealership(dealershipId);
        const { today, agingCutoff, thresholdDays } = this.deps.aging.window(dealership.timezone);
        const [s, lastSyncedAt] = await Promise.all([
          this.deps.vehicles.summary(dealershipId, today, agingCutoff, dealership),
          this.deps.dealerships.lastSyncedAt(dealershipId),
        ]);
        const staleAfterMs = this.deps.staleSyncMinutes * 60_000;
        const round2 = (x: number) => Math.round(x * 100) / 100;
        return {
          asOfDate: today,
          agingThresholdDays: thresholdDays,
          totalVehicles: s.total,
          agingVehicles: s.aging,
          agingPercentage: s.total === 0 ? 0 : round2((s.aging / s.total) * 100),
          averageDaysInStock: round2(s.avg_days ?? 0),
          agingWithoutAction: s.aging_without_action,
          ageBuckets: [
            { bucket: '0-30' as const, count: s.b0_30 },
            { bucket: '31-60' as const, count: s.b31_60 },
            { bucket: '61-90' as const, count: s.b61_90 },
            { bucket: '90+' as const, count: s.b90_plus },
          ],
          holdingCost: {
            agingTotal: round2(s.aging_holding_cost ?? 0),
            allStockTotal: round2(s.total_holding_cost ?? 0),
            currency: dealership.currency,
          },
          dataAsOf: lastSyncedAt?.toISOString() ?? null,
          dataIsStale: !lastSyncedAt || this.deps.clockNow().getTime() - lastSyncedAt.getTime() > staleAfterMs,
        };
      } finally {
        span.end();
      }
    });
  }

  private async enrich(dealership: DealershipSettings, today: string, rows: VehicleRow[]): Promise<EnrichedVehicle[]> {
    const insights = await this.deps.insights.enrich(dealership, today, rows);
    this.deps.insights.recordShown(insights.values());
    return rows.map((vehicle) => {
      const live = LIVE_STATUSES.includes(vehicle.status);
      return {
        vehicle,
        isAging: live && this.deps.aging.isAging(vehicle.daysInStock),
        ageBucket: ageBucket(vehicle.daysInStock),
        insight: insights.get(vehicle.id) ?? null,
      };
    });
  }

  private async requireDealership(id: string) {
    const d = await this.deps.dealerships.get(id);
    if (!d) throw new NotFoundError('Dealership');
    return d;
  }
}
