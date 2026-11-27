import { trace } from '@opentelemetry/api';
import type { FastifyInstance } from 'fastify';
import type { Metrics } from '../observability/metrics.js';

/**
 * Per-request RED metrics (§7.2) and trace enrichment (§7.3). The route label is the route *template*
 * (`/api/v1/vehicles/:id`), never the raw URL, to keep metric cardinality bounded.
 */
export function registerRequestObservability(app: FastifyInstance, metrics: Metrics) {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url ?? 'unmatched';
    if (route === '/metrics') return;
    const labels = { route, method: request.method, status: String(reply.statusCode) };
    metrics.httpRequests.inc(labels);
    metrics.httpDuration.observe(labels, reply.elapsedTime / 1000);

    const span = trace.getActiveSpan();
    if (span) {
      span.setAttribute('http.route', route);
      span.setAttribute('request.id', request.id);
      if (request.auth) span.setAttribute('dealership.id', request.auth.dealershipId);
      span.updateName(`${request.method} ${route}`);
    }
  });
}
