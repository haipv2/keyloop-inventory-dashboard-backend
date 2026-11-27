/**
 * Calendar-date helpers. A "LocalDate" is an ISO `YYYY-MM-DD` string with no time or zone —
 * exactly what PostgreSQL's `date` type stores. Keeping dates as strings avoids the classic
 * "midnight UTC shifted into yesterday" bugs of JS `Date`.
 */
export type LocalDate = string;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function isLocalDate(value: string): value is LocalDate {
  if (!ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** The calendar date of `instant` as seen in `timeZone` (IANA name). */
export function localDateInZone(instant: Date, timeZone: string): LocalDate {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY);
}

/** Converts a Prisma `@db.Date` value (a JS Date at UTC midnight) to a LocalDate. */
export function toLocalDate(value: Date): LocalDate {
  return value.toISOString().slice(0, 10);
}

/** Converts a LocalDate to the JS Date Prisma expects for a `@db.Date` column. */
export function fromLocalDate(value: LocalDate): Date {
  return new Date(`${value}T00:00:00Z`);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
