import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { UnauthorizedError } from '../lib/errors.js';
import type { Db } from '../lib/prisma.js';
import type { Metrics } from '../observability/metrics.js';
import {
  ActionDto,
  ActionHistoryResponse,
  AttentionQuery,
  AttentionResponse,
  ClientEventBody,
  CreateActionBody,
  DevLoginBody,
  DevLoginResponse,
  EffectivenessResponse,
  ErrorEnvelope,
  FacetsResponse,
  IdempotencyHeaders,
  ListVehiclesQuery,
  SummaryResponse,
  VehicleDto,
  VehicleIdParams,
  VehicleListResponse,
} from '../schemas/api.js';
import type { ActionService } from '../services/actionService.js';
import type { InsightsService } from '../services/insightsService.js';
import type { InventoryService } from '../services/inventoryService.js';
import { toActionDto, toVehicleDto } from './dto.js';

export interface V1Options {
  db: Db;
  metrics: Metrics;
  inventory: InventoryService;
  actions: ActionService;
  insights: InsightsService;
  devLoginEnabled: boolean;
  jwtExpiresIn: string;
  writeRateLimitPerMinute: number;
}

const errors = {
  400: ErrorEnvelope,
  401: ErrorEnvelope,
  403: ErrorEnvelope,
  404: ErrorEnvelope,
  409: ErrorEnvelope,
  429: ErrorEnvelope,
};
const bearer = [{ bearerAuth: [] }];

/** REST API v1 (§3.2). All routes except the dev login and client telemetry require a bearer token. */
export const v1Routes: FastifyPluginAsyncZod<V1Options> = async (app, opts) => {
  // ------------------------------------------------------------------ public
  if (opts.devLoginEnabled) {
    app.post(
      '/auth/dev-login',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          tags: ['auth'],
          summary: 'DEV ONLY — issue a token for a seeded user (stands in for SSO / OIDC, assumption A4)',
          body: DevLoginBody,
          response: { 200: DevLoginResponse, ...errors },
        },
      },
      async (request) => {
        const user = await opts.db.appUser.findUnique({
          where: { email: request.body.email.toLowerCase() },
          include: { dealership: { select: { id: true, code: true, name: true } } },
        });
        if (!user) throw new UnauthorizedError('Unknown user');
        const accessToken = app.signToken({ userId: user.id, dealershipId: user.dealershipId, role: user.role });
        return {
          accessToken,
          tokenType: 'Bearer' as const,
          expiresIn: opts.jwtExpiresIn,
          user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role, dealership: user.dealership },
        };
      },
    );
  }

  app.post(
    '/telemetry/client-events',
    {
      bodyLimit: 16 * 1024,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        tags: ['telemetry'],
        summary: 'Frontend telemetry: JS errors and web-vitals (§7.4)',
        body: ClientEventBody,
        response: { 202: z.null(), ...errors },
      },
    },
    async (request, reply) => {
      const event = request.body;
      if (event.type === 'error') {
        opts.metrics.clientErrors.inc();
        request.log.warn({ clientError: { message: event.message, url: event.url, stack: event.stack } }, 'client error');
      } else {
        opts.metrics.webVitals.observe({ name: event.name }, event.name === 'CLS' ? event.value * 1000 : event.value);
      }
      return reply.status(202).send(null);
    },
  );

  // ------------------------------------------------------------------ authenticated
  await app.register(async (secured) => {
    secured.addHook('onRequest', secured.authenticate);
    const s = secured.withTypeProvider<import('fastify-type-provider-zod').ZodTypeProvider>();

    s.get(
      '/vehicles',
      {
        schema: {
          tags: ['inventory'],
          summary: 'Filtered, sorted, paginated inventory with aging flags and insights (R1, R2, I1–I4)',
          security: bearer,
          querystring: ListVehiclesQuery,
          response: { 200: VehicleListResponse, ...errors },
        },
      },
      async (request) => {
        const q = request.query;
        const result = await opts.inventory.list(request.auth.dealershipId, {
          make: q.make,
          model: q.model,
          minAgeDays: q.minAgeDays,
          maxAgeDays: q.maxAgeDays,
          aging: q.aging,
          status: q.status,
          q: q.q,
          sort: q.sort,
          page: q.page,
          pageSize: q.pageSize,
        });
        return { ...result, data: result.data.map(toVehicleDto) };
      },
    );

    s.get(
      '/vehicles/facets',
      {
        schema: {
          tags: ['inventory'],
          summary: 'Distinct makes / models with counts, for filter dropdowns',
          security: bearer,
          response: { 200: FacetsResponse, ...errors },
        },
      },
      async (request) => opts.inventory.facets(request.auth.dealershipId),
    );

    s.get(
      '/vehicles/:id',
      {
        schema: {
          tags: ['inventory'],
          summary: 'Vehicle detail incl. latest action, risk tier, holding cost and suggestion',
          security: bearer,
          params: VehicleIdParams,
          response: { 200: VehicleDto, ...errors },
        },
      },
      async (request) => {
        const { vehicle } = await opts.inventory.get(request.auth.dealershipId, request.params.id);
        return toVehicleDto(vehicle);
      },
    );

    s.get(
      '/vehicles/:id/actions',
      {
        schema: {
          tags: ['actions'],
          summary: 'Action history for a vehicle, newest first (R3)',
          security: bearer,
          params: VehicleIdParams,
          response: { 200: ActionHistoryResponse, ...errors },
        },
      },
      async (request) => {
        const history = await opts.actions.history(request.auth.dealershipId, request.params.id);
        return { data: history.map(toActionDto) };
      },
    );

    s.post(
      '/vehicles/:id/actions',
      {
        preHandler: secured.requireRole('MANAGER'),
        config: {
          rateLimit: {
            max: opts.writeRateLimitPerMinute,
            timeWindow: '1 minute',
            keyGenerator: (req) => req.auth?.userId ?? req.ip,
          },
        },
        schema: {
          tags: ['actions'],
          summary: 'Log a status / proposed action (R3). Idempotent per Idempotency-Key.',
          description:
            'Returns 201 with the created action. Retrying with the same Idempotency-Key returns the original ' +
            'action (header `Idempotent-Replayed: true`) instead of creating a duplicate.',
          security: bearer,
          params: VehicleIdParams,
          headers: IdempotencyHeaders,
          body: CreateActionBody,
          response: { 201: ActionDto, ...errors },
        },
      },
      async (request, reply) => {
        const { action, replayed } = await opts.actions.record({
          dealershipId: request.auth.dealershipId,
          userId: request.auth.userId,
          vehicleId: request.params.id,
          actionType: request.body.actionType,
          note: request.body.note || null,
          source: request.body.source,
          ruleId: request.body.ruleId ?? null,
          idempotencyKey: request.headers['idempotency-key'],
        });
        request.log.info(
          { event: 'vehicle.action_logged', vehicleId: action.vehicleId, actionType: action.actionType, replayed },
          'vehicle.action_logged',
        );
        if (replayed) reply.header('idempotent-replayed', 'true');
        return reply.status(201).send(toActionDto(action));
      },
    );

    s.get(
      '/inventory/summary',
      {
        schema: {
          tags: ['inventory'],
          summary: 'KPI header: totals, aging count / %, avg days in stock, age buckets, holding cost, data freshness',
          security: bearer,
          response: { 200: SummaryResponse, ...errors },
        },
      },
      async (request) => opts.inventory.summary(request.auth.dealershipId),
    );

    s.get(
      '/insights/attention',
      {
        schema: {
          tags: ['insights'],
          summary: 'Prioritised "Needs attention" queue with reason chips and suggested action (I3, I4)',
          security: bearer,
          querystring: AttentionQuery,
          response: { 200: AttentionResponse, ...errors },
        },
      },
      async (request) => {
        const r = await opts.insights.attentionQueue(request.auth.dealershipId, request.query.limit);
        return {
          asOfDate: r.today,
          totalNeedingAttention: r.totalNeedingAttention,
          data: r.items.map(toVehicleDto),
        };
      },
    );

    s.get(
      '/insights/action-effectiveness',
      {
        schema: {
          tags: ['insights'],
          summary: 'Outcome per action type and per suggestion rule for this dealership (I5)',
          security: bearer,
          response: { 200: EffectivenessResponse, ...errors },
        },
      },
      async (request) => opts.insights.actionEffectiveness(request.auth.dealershipId),
    );
  });
};
