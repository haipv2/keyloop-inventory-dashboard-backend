/**
 * Injectable clock (§3 AgingService). Production uses the system clock; tests pass a fixed clock so
 * aging boundaries (day 90 vs 91, midnight across timezones) are deterministic.
 */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export function fixedClock(instant: Date | string): Clock {
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  return { now: () => new Date(at.getTime()) };
}
