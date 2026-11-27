/**
 * DMS import CLI (§5.3). In production this runs on a schedule (e.g. every 15 min) per dealership.
 *
 *   npm run import -- --dealership LDN --file ./data/feed.csv [--partial] [--max-removal-share 0.2]
 *
 * Exit codes: 0 = applied, 1 = aborted / failed (nothing applied), 2 = applied with rejected rows.
 */
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { parse } from 'csv-parse/sync';
import { createPrisma } from '../lib/prisma.js';
import { ImportAbortedError, importFeed } from '../jobs/importer.js';

const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...extra }));

async function main() {
  const { values } = parseArgs({
    options: {
      dealership: { type: 'string' },
      file: { type: 'string' },
      partial: { type: 'boolean', default: false },
      'max-removal-share': { type: 'string', default: '0.2' },
    },
  });
  if (!values.dealership || !values.file) {
    console.error('usage: import --dealership <CODE> --file <feed.csv> [--partial] [--max-removal-share 0.2]');
    process.exit(1);
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const records = parse(await readFile(values.file, 'utf8'), {
    columns: (header: string[]) => header.map((h) => h.trim().toLowerCase()),
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Record<string, unknown>[];

  const db = createPrisma(databaseUrl);
  try {
    const report = await importFeed(db, {
      dealershipCode: values.dealership,
      records,
      complete: !values.partial,
      maxRemovalShare: Number(values['max-removal-share']),
    });
    // Metrics for the ingestion dashboard (§7.2): rows imported / rejected, duration.
    log(report.rejected.length ? 'warn' : 'info', 'import.completed', {
      event: 'import.completed',
      ...report,
      import_rows_total: { ok: report.upserted, rejected: report.rejected.length },
    });
    process.exitCode = report.rejected.length ? 2 : 0;
  } catch (err) {
    if (err instanceof ImportAbortedError) {
      log('error', 'import.aborted', { event: 'import.aborted', dealership: values.dealership, reason: err.message, ...err.details });
    } else {
      log('error', 'import.failed', { event: 'import.failed', error: (err as Error).message });
    }
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

void main();
