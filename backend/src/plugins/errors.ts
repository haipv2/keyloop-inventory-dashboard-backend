import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from 'fastify-type-provider-zod';
import { AppError } from '../lib/errors.js';

/**
 * One error envelope for every failure (§3.2): `{ error: { code, message, details?, requestId } }`.
 * The requestId is also in the `X-Request-Id` header, so a screenshot of an error is enough to find the logs.
 */
export function registerErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const requestId = request.id;

    if (hasZodFastifySchemaValidationErrors(err)) {
      request.log.warn({ validation: err.validation, context: err.validationContext }, 'request validation failed');
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: `Invalid ${err.validationContext ?? 'request'}`,
          details: err.validation.map((v) => ({
            path: v.instancePath.replace(/^\//, '').replaceAll('/', '.'),
            message: v.message,
          })),
          requestId,
        },
      });
    }

    if (err instanceof AppError) {
      if (err.statusCode >= 500) request.log.error({ err }, err.message);
      else request.log.info({ code: err.code, statusCode: err.statusCode }, err.message);
      return reply.status(err.statusCode).send({
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}), requestId },
      });
    }

    if (isResponseSerializationError(err)) {
      request.log.error({ err, issues: err.cause?.issues }, 'response failed contract validation');
      return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId } });
    }

    // Fastify's own 4xx (malformed JSON, payload too large, rate limit, unsupported media type, ...).
    const status = err.statusCode ?? 500;
    if (status < 500) {
      request.log.warn({ code: err.code, statusCode: status }, err.message);
      return reply.status(status).send({
        error: { code: status === 429 ? 'RATE_LIMITED' : (err.code ?? 'BAD_REQUEST'), message: err.message, requestId },
      });
    }

    request.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId } });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
      error: { code: 'NOT_FOUND', message: `Route ${request.method} ${request.url} not found`, requestId: request.id },
    });
  });
}
