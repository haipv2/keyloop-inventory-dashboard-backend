import { randomUUID } from 'node:crypto';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { trace } from '@opentelemetry/api';
import Fastify, { LogController, type FastifyServerOptions } from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { AppConfig } from './config.js';
import { AgingService } from './services/agingService.js';
import { defaultInsightsConfig, type InsightsConfig } from './config/insights.js';
import { systemClock, type Clock } from './lib/clock.js';
import type { Db } from './lib/prisma.js';
import { startBusinessMetrics } from './observability/businessMetrics.js';
import { createMetrics, type Metrics } from './observability/metrics.js';
import { authPlugin } from './plugins/auth.js';
import { registerErrorHandling } from './plugins/errors.js';
import { registerRequestObservability } from './plugins/observability.js';
import { DealershipRepository } from './repositories/dealershipRepository.js';
import { InsightsRepository } from './repositories/insightsRepository.js';
import { VehicleRepository } from './repositories/vehicleRepository.js';
import { healthRoutes } from './routes/health.js';
import { v1Routes } from './routes/v1.js';
import { ActionService } from './services/actionService.js';
import { InsightsService } from './services/insightsService.js';
import { InventoryService } from './services/inventoryService.js';

export interface AppDeps {
  config: AppConfig;
  db: Db;
  clock?: Clock;
  metrics?: Metrics;
  insightsConfig?: InsightsConfig;
  logger?: FastifyServerOptions['logger'];
}

const REQUEST_ID = /^[A-Za-z0-9_\-.:]{1,128}$/;

/**
 * Composition root: wires repositories → services → routes. Everything is injected (DB, clock, metrics),
 * so integration tests build the real app against a throwaway Postgres with a fixed clock.
 */
export async function buildApp(deps: AppDeps) {
  const { config, db } = deps;
  const clock = deps.clock ?? systemClock;
  const metrics = deps.metrics ?? createMetrics({ collectDefaults: config.NODE_ENV !== 'test' });

  const app = Fastify({
    logger: deps.logger ?? {
      level: config.LOG_LEVEL,
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', '*.email'], censor: '[redacted]' },
      // Correlate logs with traces (§7.1): every line carries the active traceId / spanId.
      mixin() {
        const ctx = trace.getActiveSpan()?.spanContext();
        return ctx ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
      },
    },
    // Accept a caller-supplied X-Request-Id (validated) or generate one; it is echoed back on every response.
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    },
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 64 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerErrorHandling(app);
  registerRequestObservability(app, metrics);

  await app.register(helmet, {
    // Swagger UI needs inline scripts/styles; the API itself only serves JSON.
    contentSecurityPolicy: false,
  });
  await app.register(rateLimit, { global: false });
  await app.register(authPlugin, { secret: config.JWT_SECRET, expiresIn: config.JWT_EXPIRES_IN });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Intelligent Inventory Dashboard API',
        version: '1.0.0',
        description:
          'Inventory visualisation (R1), aging stock identification (R2), actionable insights (R3) and the ' +
          'intelligence layer (§4). See docs/SYSTEM_DESIGN.md.',
      },
      servers: [{ url: '/' }],
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // ---------------------------------------------------------------- wiring
  const aging = new AgingService(clock, config.AGING_THRESHOLD_DAYS);
  const insightsConfig = deps.insightsConfig ?? defaultInsightsConfig(config.AGING_THRESHOLD_DAYS);
  const vehicles = new VehicleRepository(db);
  const dealerships = new DealershipRepository(db);
  const insightsRepo = new InsightsRepository(db);
  const insights = new InsightsService({ vehicles, insights: insightsRepo, dealerships, aging, config: insightsConfig, metrics });
  const inventory = new InventoryService({
    vehicles,
    dealerships,
    aging,
    insights,
    staleSyncMinutes: config.STALE_SYNC_MINUTES,
    clockNow: () => clock.now(),
  });
  const actions = new ActionService({ db, metrics });

  await app.register(healthRoutes, { db, metrics });
  await app.register(v1Routes, {
    prefix: '/api/v1',
    db,
    metrics,
    inventory,
    actions,
    insights,
    devLoginEnabled: config.AUTH_DEV_LOGIN_ENABLED,
    jwtExpiresIn: config.JWT_EXPIRES_IN,
    writeRateLimitPerMinute: config.RATE_LIMIT_WRITES_PER_MINUTE,
  });

  const stopBusinessMetrics = startBusinessMetrics({
    db,
    aging,
    metrics,
    intervalSeconds: config.NODE_ENV === 'test' ? 0 : config.BUSINESS_METRICS_INTERVAL_SECONDS,
    logger: app.log,
  });
  app.addHook('onClose', async () => stopBusinessMetrics());

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
