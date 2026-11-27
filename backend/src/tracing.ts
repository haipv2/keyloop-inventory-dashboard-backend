/**
 * OpenTelemetry bootstrap (§7.3). Loaded BEFORE the app via `node --import ./dist/tracing.js`, so
 * auto-instrumentation can patch `http` before anything imports it.
 *
 * Tracing is opt-in: it only starts when OTEL_EXPORTER_OTLP_ENDPOINT is set. Sampling is controlled by
 * the standard OTEL_TRACES_SAMPLER / OTEL_TRACES_SAMPLER_ARG variables (e.g. parentbased_traceidratio, 0.1).
 */
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';

const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

if (endpoint) {
  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? 'inventory-api',
    traceExporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => ['/healthz', '/readyz', '/metrics'].includes(req.url ?? ''),
      }),
      new PrismaInstrumentation(),
    ],
  });
  sdk.start();
  const shutdown = () => {
    sdk.shutdown().catch(() => undefined);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
