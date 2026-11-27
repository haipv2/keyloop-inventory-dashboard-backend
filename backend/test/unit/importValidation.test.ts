import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { validateRecords } from '../../src/jobs/importer.js';

const row = (overrides: Record<string, unknown> = {}) => ({
  dms_stock_id: 'X-1',
  stock_number: 'S1',
  vin: 'WF0XXXGCDX1234567',
  make: 'Ford',
  model: 'Focus',
  trim: '',
  model_year: '2023',
  mileage: '1000',
  color: '',
  list_price: '17250.50',
  stocked_at: '2026-11-20',
  status: '',
  sold_at: '',
  ...overrides,
});

describe('DMS import row validation (§5.3)', () => {
  it('accepts a valid CSV row, coercing numbers and defaulting status', () => {
    const { valid, rejected } = validateRecords([row()]);
    expect(rejected).toEqual([]);
    expect(valid[0]).toMatchObject({ model_year: 2023, mileage: 1000, list_price: 17250.5, status: 'IN_STOCK', trim: undefined });
  });

  it('rejects invalid rows individually with their CSV line number, never coercing them', () => {
    const { valid, rejected } = validateRecords([
      row({ dms_stock_id: 'A' }),
      row({ dms_stock_id: 'B', vin: 'BADVINWITHIOQ' }),
      row({ dms_stock_id: 'C', list_price: 'not-a-price' }),
      row({ dms_stock_id: 'D', stocked_at: '2026-02-30' }),
      row({ dms_stock_id: 'E', status: 'SOLD' }),
      row({ dms_stock_id: 'F', sold_at: '2026-01-01' }),
    ]);
    expect(valid.map((v) => v.dms_stock_id)).toEqual(['A']);
    expect(rejected.map((r) => [r.line, r.dmsStockId])).toEqual([
      [3, 'B'],
      [4, 'C'],
      [5, 'D'],
      [6, 'E'],
      [7, 'F'],
    ]);
    expect(rejected[0]!.errors[0]).toMatch(/^vin:/);
    expect(rejected[3]!.errors).toContain('sold_at: sold_at is required for SOLD rows');
    expect(rejected[4]!.errors).toContain('sold_at: sold_at must not be before stocked_at');
  });

  it('rejects duplicate stock ids within one feed', () => {
    const { valid, rejected } = validateRecords([row(), row()]);
    expect(valid).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ line: 3, errors: ['duplicate dms_stock_id in feed'] });
  });
});

describe('configuration (§8)', () => {
  const base = { DATABASE_URL: 'postgresql://x', JWT_SECRET: 'x'.repeat(32) };

  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c.AGING_THRESHOLD_DAYS).toBe(90);
    expect(c.AUTH_DEV_LOGIN_ENABLED).toBe(false);
  });

  it('fails fast on an invalid configuration', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, AGING_THRESHOLD_DAYS: '-1' })).toThrow(/AGING_THRESHOLD_DAYS/);
  });

  it('refuses the dev login stub in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', AUTH_DEV_LOGIN_ENABLED: 'true' })).toThrow(/production/);
  });
});
