import { describe, expect, it } from 'vitest';
import { ageBucket, AgingService } from '../../src/services/agingService.js';
import { fixedClock } from '../../src/lib/clock.js';
import { addDays, daysBetween, isLocalDate, localDateInZone } from '../../src/lib/dates.js';

describe('date helpers', () => {
  it('resolves the calendar date in the dealership timezone, not UTC', () => {
    const lateEveningUtc = new Date('2026-11-26T23:30:00Z');
    expect(localDateInZone(lateEveningUtc, 'Europe/London')).toBe('2026-11-26');
    expect(localDateInZone(lateEveningUtc, 'Asia/Tokyo')).toBe('2026-11-27');
    expect(localDateInZone(new Date('2026-11-27T02:00:00Z'), 'America/Los_Angeles')).toBe('2026-11-26');
  });

  it('handles DST transitions (Europe/London switches to BST on 2026-03-29)', () => {
    expect(localDateInZone(new Date('2026-03-28T23:30:00Z'), 'Europe/London')).toBe('2026-03-28');
    expect(localDateInZone(new Date('2026-03-29T23:30:00Z'), 'Europe/London')).toBe('2026-03-30');
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
  });

  it('adds days across month, year and leap-day boundaries', () => {
    expect(addDays('2026-11-26', -90)).toBe('2026-08-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
  });

  it('validates ISO dates strictly', () => {
    expect(isLocalDate('2026-02-28')).toBe(true);
    expect(isLocalDate('2026-02-30')).toBe(false);
    expect(isLocalDate('26-02-2026')).toBe(false);
    expect(isLocalDate('2026-2-3')).toBe(false);
  });
});

describe('AgingService — the aging rule (R2)', () => {
  const aging = new AgingService(fixedClock('2026-11-26T12:00:00Z'), 90);

  it('flags a vehicle on day 91, not on day 90 (strictly greater than the threshold)', () => {
    expect(aging.isAging(90)).toBe(false);
    expect(aging.isAging(91)).toBe(true);
  });

  it('computes days in stock as whole calendar days and never negative', () => {
    expect(aging.daysInStock('2026-11-26', '2026-11-26')).toBe(0);
    expect(aging.daysInStock('2026-08-28', '2026-11-26')).toBe(90);
    expect(aging.daysInStock('2026-08-27', '2026-11-26')).toBe(91);
    expect(aging.daysInStock('2026-12-01', '2026-11-26')).toBe(0); // future stock-in date from a bad feed
  });

  it('derives the SQL cut-off so that `stocked_at < cutoff` ⇔ aging', () => {
    const w = aging.window('Europe/London');
    expect(w).toEqual({ today: '2026-11-26', agingCutoff: '2026-08-28', thresholdDays: 90 });
    // stocked on the cut-off date = exactly 90 days → not aging; the day before → 91 days → aging
    expect(aging.isAging(aging.daysInStock(w.agingCutoff, w.today))).toBe(false);
    expect(aging.isAging(aging.daysInStock(addDays(w.agingCutoff, -1), w.today))).toBe(true);
  });

  it('uses the dealership-local "today" around midnight', () => {
    const justBeforeMidnightUtc = new AgingService(fixedClock('2026-11-26T23:30:00Z'), 90);
    // For London it is still the 26th; for Tokyo it is already the 27th → one more day in stock.
    expect(justBeforeMidnightUtc.window('Europe/London').today).toBe('2026-11-26');
    expect(justBeforeMidnightUtc.window('Asia/Tokyo').today).toBe('2026-11-27');
    const stocked = '2026-08-28';
    expect(justBeforeMidnightUtc.isAging(justBeforeMidnightUtc.daysInStock(stocked, '2026-11-26'))).toBe(false);
    expect(justBeforeMidnightUtc.isAging(justBeforeMidnightUtc.daysInStock(stocked, '2026-11-27'))).toBe(true);
  });

  it('translates an age range into stocked_at bounds', () => {
    expect(aging.stockedAtBounds('2026-11-26', 30, 60)).toEqual({
      stockedOnOrBefore: '2026-10-27',
      stockedOnOrAfter: '2026-09-27',
    });
    expect(aging.stockedAtBounds('2026-11-26')).toEqual({});
  });

  it('honours a configurable threshold', () => {
    const sixty = new AgingService(fixedClock('2026-11-26T12:00:00Z'), 60);
    expect(sixty.isAging(61)).toBe(true);
    expect(sixty.window('Europe/London').agingCutoff).toBe('2026-09-27');
  });

  it('rejects an invalid threshold', () => {
    expect(() => new AgingService(fixedClock(new Date()), 0)).toThrow();
    expect(() => new AgingService(fixedClock(new Date()), 1.5)).toThrow();
  });
});

describe('ageBucket', () => {
  it.each([
    [0, '0-30'],
    [30, '0-30'],
    [31, '31-60'],
    [60, '31-60'],
    [61, '61-90'],
    [90, '61-90'],
    [91, '90+'],
    [400, '90+'],
  ])('%i days → %s', (days, bucket) => {
    expect(ageBucket(days)).toBe(bucket);
  });
});
