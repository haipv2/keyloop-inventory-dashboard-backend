/** Exports the OpenAPI document generated from the route schemas:  npm run openapi  → ../docs/openapi.json */
import { writeFile } from 'node:fs/promises';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../lib/prisma.js';

async function main() {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@localhost:5432/unused',
    JWT_SECRET: 'x'.repeat(32),
    AUTH_DEV_LOGIN_ENABLED: 'true',
  });
  // The DB is never touched: building the app only registers routes.
  const app = await buildApp({ config, db: createPrisma(config.DATABASE_URL), logger: false });
  await app.ready();
  const out = new URL('../../../docs/openapi.json', import.meta.url);
  await writeFile(out, `${JSON.stringify(app.swagger(), null, 2)}\n`);
  console.log(`wrote ${out.pathname}`);
  await app.close();
}

void main();
