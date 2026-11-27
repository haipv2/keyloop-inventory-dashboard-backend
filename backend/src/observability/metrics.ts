import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Prometheus metric catalogue (§7.2). One registry per app instance (not the prom-client global),
 * so tests can build many apps in one process without "metric already registered" errors.
 */
export function createMetrics(options: { collectDefaults?: boolean } = {}) {
  const registry = new Registry();
  if (options.collectDefaults ?? true) collectDefaultMetrics({ register: registry });

  const httpRequests = new Counter({
    name: 'http_server_requests_total',
    help: 'HTTP requests by route, method and status',
    labelNames: ['route', 'method', 'status'] as const,
    registers: [registry],
  });
  const httpDuration = new Histogram({
    name: 'http_server_duration_seconds',
    help: 'HTTP request latency',
    labelNames: ['route', 'method', 'status'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5],
    registers: [registry],
  });
  const dbQueryDuration = new Histogram({
    name: 'db_query_duration_seconds',
    help: 'Database query latency by SQL operation',
    labelNames: ['operation'] as const,
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2],
    registers: [registry],
  });
  const actionsLogged = new Counter({
    name: 'vehicle_actions_logged_total',
    help: 'Actions logged by managers',
    labelNames: ['action_type', 'source'] as const,
    registers: [registry],
  });
  const recommendationsShown = new Counter({
    name: 'recommendations_shown_total',
    help: 'Suggested actions returned to the dashboard, by rule',
    labelNames: ['rule'] as const,
    registers: [registry],
  });
  const recommendationsAccepted = new Counter({
    name: 'recommendations_accepted_total',
    help: 'Actions logged from a suggestion, by rule (acceptance rate = accepted / shown)',
    labelNames: ['rule'] as const,
    registers: [registry],
  });
  const inventoryVehicles = new Gauge({
    name: 'inventory_vehicles',
    help: 'Live vehicles (IN_STOCK + RESERVED) per dealership, split by aging',
    labelNames: ['dealership', 'aging'] as const,
    registers: [registry],
  });
  const agingWithoutAction = new Gauge({
    name: 'aging_vehicles_without_action',
    help: 'Aging vehicles with no action logged, per dealership',
    labelNames: ['dealership'] as const,
    registers: [registry],
  });
  const importLastSuccess = new Gauge({
    name: 'import_last_success_timestamp',
    help: 'Unix time (seconds) of the last successful DMS import, per dealership',
    labelNames: ['dealership'] as const,
    registers: [registry],
  });
  const clientErrors = new Counter({
    name: 'frontend_errors_total',
    help: 'JavaScript errors reported by the SPA',
    registers: [registry],
  });
  const webVitals = new Histogram({
    name: 'frontend_web_vitals',
    help: 'Web vitals reported by the SPA (LCP/INP/FCP/TTFB in ms; CLS is scaled ×1000)',
    labelNames: ['name'] as const,
    buckets: [10, 50, 100, 200, 500, 1000, 2500, 4000, 8000],
    registers: [registry],
  });

  return {
    registry,
    httpRequests,
    httpDuration,
    dbQueryDuration,
    actionsLogged,
    recommendationsShown,
    recommendationsAccepted,
    inventoryVehicles,
    agingWithoutAction,
    importLastSuccess,
    clientErrors,
    webVitals,
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
