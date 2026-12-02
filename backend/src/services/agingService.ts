import type { Clock } from '../lib/clock.js';
import { addDays, daysBetween, localDateInZone, type LocalDate } from '../lib/dates.js';

/**
 * AgingService (R2) — the ONE place that owns the aging rule (§3).
 *
 *   days_in_stock = today − stocked_at        (whole calendar days, dealership timezone)
 *   aging        ⇔ days_in_stock > threshold   ⇔ stocked_at < today − threshold
 *
 * "today" is resolved in the dealership's timezone through an injectable clock and handed to SQL as a
 * parameter, never taken from the database's `current_date` (§3.1) — so the rule is deterministic,
 * unit-testable and correct around midnight for dealerships in other timezones than the DB server.
 */
export const AGE_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export interface AgingWindow {
  /** Dealership-local calendar date. */
  today: LocalDate;
  /** A vehicle is aging iff `stocked_at < agingCutoff`. */
  agingCutoff: LocalDate;
  thresholdDays: number;
}

export interface StockedAtBounds {
  /** stocked_at <= value  (from minAgeDays) */
  stockedOnOrBefore?: LocalDate;
  /** stocked_at >= value  (from maxAgeDays) */
  stockedOnOrAfter?: LocalDate;
}

export class AgingService {
  constructor(
    private readonly clock: Clock,
    readonly thresholdDays: number,
  ) {
    if (!Number.isInteger(thresholdDays) || thresholdDays <= 0) {
      throw new Error(`Aging threshold must be a positive integer, got ${thresholdDays}`);
    }
  }

  today(timeZone: string): LocalDate {
    return localDateInZone(this.clock.now(), timeZone);
  }

  window(timeZone: string): AgingWindow {
    const today = this.today(timeZone);
    return { today, agingCutoff: addDays(today, -this.thresholdDays), thresholdDays: this.thresholdDays };
  }

  daysInStock(stockedAt: LocalDate, today: LocalDate): number {
    // A vehicle stocked "in the future" (bad feed / clock skew) is treated as 0 days, never negative.
    return Math.max(0, daysBetween(stockedAt, today));
  }

  isAging(daysInStock: number): boolean {
    return daysInStock > this.thresholdDays;
  }

  /**
   * Translates an age range into an index-friendly range predicate on `stocked_at`:
   *   days >= min ⇔ stocked_at <= today − min
   *   days <= max ⇔ stocked_at >= today − max
   */
  stockedAtBounds(today: LocalDate, minAgeDays?: number, maxAgeDays?: number): StockedAtBounds {
    const bounds: StockedAtBounds = {};
    if (minAgeDays !== undefined) bounds.stockedOnOrBefore = addDays(today, -minAgeDays);
    if (maxAgeDays !== undefined) bounds.stockedOnOrAfter = addDays(today, -maxAgeDays);
    return bounds;
  }
}

/** Standard 30-day aging buckets (A7): 0–30 / 31–60 / 61–90 / 90+ (i.e. > 90). */
export function ageBucket(daysInStock: number): AgeBucket {
  if (daysInStock <= 30) return '0-30';
  if (daysInStock <= 60) return '31-60';
  if (daysInStock <= 90) return '61-90';
  return '90+';
}
