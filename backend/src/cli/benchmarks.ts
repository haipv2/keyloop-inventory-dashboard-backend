/** Nightly benchmark job (§4.3):  npm run benchmarks */
import { computeBenchmarks } from '../jobs/benchmarks.js';
import { createPrisma } from '../lib/prisma.js';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const db = createPrisma(databaseUrl);
  try {
    const result = await computeBenchmarks(db, { today: new Date().toISOString().slice(0, 10) });
    console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), msg: 'benchmarks.completed', ...result }));
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ level: 'error', msg: 'benchmarks.failed', error: (err as Error).message }));
  process.exit(1);
});
