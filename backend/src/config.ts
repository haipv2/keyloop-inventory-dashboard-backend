import { z } from 'zod';

/**
 * All runtime configuration comes from environment variables and is validated once at startup (§8).
 * An invalid configuration fails fast with a readable message instead of misbehaving later.
 */
const boolish = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  AGING_THRESHOLD_DAYS: z.coerce.number().int().positive().default(90),
  AUTH_DEV_LOGIN_ENABLED: boolish.default(false),
  STALE_SYNC_MINUTES: z.coerce.number().int().positive().default(60),
  BUSINESS_METRICS_INTERVAL_SECONDS: z.coerce.number().int().nonnegative().default(60),
  /** Trust X-Forwarded-* headers — enable only when running behind the reverse proxy (Nginx / LB). */
  TRUST_PROXY: boolish.default(false),
  RATE_LIMIT_WRITES_PER_MINUTE: z.coerce.number().int().positive().default(60),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().default('inventory-api'),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const config = parsed.data;
  if (config.NODE_ENV === 'production' && config.AUTH_DEV_LOGIN_ENABLED) {
    throw new Error('AUTH_DEV_LOGIN_ENABLED must not be enabled in production');
  }
  return config;
}
