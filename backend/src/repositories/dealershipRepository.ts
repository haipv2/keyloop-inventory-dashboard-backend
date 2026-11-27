import type { Db } from '../lib/prisma.js';

export interface DealershipSettings {
  id: string;
  code: string;
  name: string;
  timezone: string;
  lastSyncedAt: Date | null;
  floorplanRatePct: number;
  dailyOverhead: number;
  currency: string;
}

const CACHE_TTL_MS = 30_000;

/**
 * Dealership settings are read on every request (timezone, cost inputs) and change rarely, so they are
 * cached in-process for 30 s. `lastSyncedAt` is read fresh for the summary (it drives "Data as of").
 */
export class DealershipRepository {
  private readonly cache = new Map<string, { value: DealershipSettings; expiresAt: number }>();

  constructor(private readonly db: Db) {}

  async get(id: string): Promise<DealershipSettings | null> {
    const hit = this.cache.get(id);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const d = await this.db.dealership.findUnique({ where: { id } });
    if (!d) return null;
    const value: DealershipSettings = {
      id: d.id,
      code: d.code,
      name: d.name,
      timezone: d.timezone,
      lastSyncedAt: d.lastSyncedAt,
      floorplanRatePct: Number(d.floorplanRatePct),
      dailyOverhead: Number(d.dailyOverhead),
      currency: d.currency,
    };
    this.cache.set(id, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }

  async lastSyncedAt(id: string): Promise<Date | null> {
    const d = await this.db.dealership.findUnique({ where: { id }, select: { lastSyncedAt: true } });
    return d?.lastSyncedAt ?? null;
  }
}
