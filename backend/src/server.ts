import type { FastifyBaseLogger } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPrisma } from './lib/prisma.js';
import { createMetrics } from './observability/metrics.js';

/** Process entrypoint: config → DB → app → listen, with graceful shutdown for rolling deploys. */
async function main() {
  const config = loadConfig();
  const metrics = createMetrics();
  let logger: FastifyBaseLogger | undefined;
  // Prisma's slow-query / error logs go through the app logger once it exists.
  const db = createPrisma(config.DATABASE_URL, { metrics, logger: () => logger });
  const app = await buildApp({ config, db, metrics });
  logger = app.log;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await app.close(); // stops accepting connections, drains in-flight requests
      await db.$disconnect();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await db.$connect();
  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
