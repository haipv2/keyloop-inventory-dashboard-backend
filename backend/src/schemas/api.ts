import { ActionSource, ActionType, VehicleStatus } from '@prisma/client';
import { z } from 'zod';
import { AGE_BUCKETS } from '../services/agingService.js';
import { RISK_TIERS } from '../services/insightsRules.js';
import { SORT_FIELDS } from '../repositories/vehicleRepository.js';

/**
 * API contract (§3.2). These Zod schemas are the single definition used for runtime validation,
 * response serialisation and the generated OpenAPI document (served at /docs, exported to docs/openapi.json).
 */

// ---------------------------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------------------------

export const ErrorEnvelope = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
      requestId: z.string(),
    }),
  })
  .meta({ id: 'ErrorEnvelope' });

export const VehicleIdParams = z.object({ id: z.uuid() });

const ActionTypeEnum = z.enum(ActionType);
const ActionSourceEnum = z.enum(ActionSource);
const VehicleStatusEnum = z.enum(VehicleStatus);
const RiskTierEnum = z.enum(RISK_TIERS);

export const ActionDto = z
  .object({
    id: z.uuid(),
    vehicleId: z.uuid(),
    actionType: ActionTypeEnum,
    note: z.string().nullable(),
    source: ActionSourceEnum,
    ruleId: z.string().nullable(),
    createdAt: z.string().describe('ISO-8601 timestamp'),
    createdBy: z.object({ id: z.uuid(), displayName: z.string() }),
  })
  .meta({ id: 'Action' });

const LatestActionDto = ActionDto.omit({ vehicleId: true });

export const HoldingCostDto = z.object({
  daily: z.number(),
  total: z.number(),
  currency: z.string(),
});

export const RecommendationDto = z
  .object({
    actionType: ActionTypeEnum,
    ruleId: z.string(),
    rulesetVersion: z.string(),
    reasons: z.array(z.string()),
  })
  .meta({ id: 'Recommendation' });

export const ReasonDto = z.object({ code: z.string(), label: z.string() });

export const VehicleDto = z
  .object({
    id: z.uuid(),
    dmsStockId: z.string(),
    stockNumber: z.string(),
    vin: z.string(),
    make: z.string(),
    model: z.string(),
    trim: z.string().nullable(),
    modelYear: z.number().int(),
    mileage: z.number().int(),
    color: z.string().nullable(),
    listPrice: z.number(),
    status: VehicleStatusEnum,
    stockedAt: z.string().describe('Stock-in date (YYYY-MM-DD) — drives aging'),
    soldAt: z.string().nullable(),
    daysInStock: z.number().int().describe('Whole days since stock-in, in the dealership timezone'),
    isAging: z.boolean().describe('daysInStock > AGING_THRESHOLD_DAYS (live stock only)'),
    ageBucket: z.enum(AGE_BUCKETS),
    latestAction: LatestActionDto.nullable(),
    riskTier: RiskTierEnum.nullable().describe('null for sold / removed vehicles'),
    holdingCost: HoldingCostDto.nullable(),
    priorityScore: z.number().int().min(0).max(100).nullable(),
    reasons: z.array(ReasonDto),
    recommendation: RecommendationDto.nullable(),
    benchmark: z
      .object({
        scope: z.enum(['DEALERSHIP', 'GROUP']),
        medianDaysToSell: z.number().int(),
        p75DaysToSell: z.number().int(),
        sampleSize: z.number().int(),
      })
      .nullable(),
  })
  .meta({ id: 'Vehicle' });

// ---------------------------------------------------------------------------------------------
// GET /vehicles
// ---------------------------------------------------------------------------------------------

const optionalTrimmed = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => (v ? v : undefined));

const SORT_PATTERN = new RegExp(`^(${SORT_FIELDS.join('|')}):(asc|desc)$`);

export const ListVehiclesQuery = z
  .object({
    make: optionalTrimmed,
    model: optionalTrimmed,
    minAgeDays: z.coerce.number().int().min(0).max(36500).optional(),
    maxAgeDays: z.coerce.number().int().min(0).max(36500).optional(),
    aging: z.stringbool().optional().describe('true = only vehicles over the aging threshold'),
    status: z
      .string()
      .optional()
      .describe(`Comma-separated: ${Object.values(VehicleStatus).join(',')}. Default IN_STOCK,RESERVED`)
      .transform((v) => (v ? v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) : undefined))
      .pipe(z.array(VehicleStatusEnum).optional()),
    q: z.string().trim().max(50).optional().describe('VIN or stock-number search (substring)'),
    sort: z
      .string()
      .regex(SORT_PATTERN, `sort must be <field>:<asc|desc>, field one of ${SORT_FIELDS.join(', ')}`)
      .default('daysInStock:desc')
      .transform((v) => {
        const [field, direction] = v.split(':') as [(typeof SORT_FIELDS)[number], 'asc' | 'desc'];
        return { field, direction };
      }),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((q) => q.minAgeDays === undefined || q.maxAgeDays === undefined || q.minAgeDays <= q.maxAgeDays, {
    message: 'minAgeDays must be <= maxAgeDays',
    path: ['minAgeDays'],
  })
  .refine((q) => !q.model || q.make, { message: 'model filter requires make', path: ['model'] });

export const VehicleListResponse = z.object({
  data: z.array(VehicleDto),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  currency: z.string(),
});

export const FacetsResponse = z.object({
  makes: z.array(
    z.object({
      make: z.string(),
      count: z.number().int(),
      models: z.array(z.object({ model: z.string(), count: z.number().int() })),
    }),
  ),
});

export const SummaryResponse = z.object({
  asOfDate: z.string().describe('Dealership-local date the figures are computed for'),
  agingThresholdDays: z.number().int(),
  totalVehicles: z.number().int(),
  agingVehicles: z.number().int(),
  agingPercentage: z.number(),
  averageDaysInStock: z.number(),
  agingWithoutAction: z.number().int(),
  ageBuckets: z.array(z.object({ bucket: z.enum(AGE_BUCKETS), count: z.number().int() })),
  holdingCost: z.object({ agingTotal: z.number(), allStockTotal: z.number(), currency: z.string() }),
  dataAsOf: z.string().nullable().describe('Last successful DMS sync (ISO timestamp)'),
  dataIsStale: z.boolean(),
});

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

export const CreateActionBody = z
  .object({
    actionType: ActionTypeEnum,
    note: z.string().trim().max(1000).optional().nullable(),
    source: ActionSourceEnum.default('MANUAL'),
    ruleId: z
      .string()
      .regex(/^RULE-\d+$/)
      .optional()
      .nullable(),
  })
  .refine((b) => b.source === 'MANUAL' || !!b.ruleId, {
    message: 'ruleId is required when source is SUGGESTED',
    path: ['ruleId'],
  })
  .refine((b) => b.actionType !== 'OTHER' || !!b.note, {
    message: 'A note is required when actionType is OTHER',
    path: ['note'],
  });

export const IdempotencyHeaders = z.object({
  'idempotency-key': z
    .string()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9_\-:.]+$/)
    .describe('Client-generated unique key (e.g. a UUID); a retry with the same key returns the original action'),
});

export const ActionHistoryResponse = z.object({ data: z.array(ActionDto) });

// ---------------------------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------------------------

export const AttentionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const AttentionResponse = z.object({
  asOfDate: z.string(),
  totalNeedingAttention: z.number().int(),
  data: z.array(VehicleDto),
});

export const EffectivenessResponse = z.object({
  rulesetVersion: z.string(),
  minimumOutcomes: z.number().int(),
  byActionType: z.array(
    z.object({
      actionType: ActionTypeEnum,
      actionsLogged: z.number().int(),
      soldAfterAction: z.number().int(),
      medianDaysToSale: z.number().nullable(),
      sufficientData: z.boolean(),
    }),
  ),
  byRule: z.array(
    z.object({
      ruleId: z.string(),
      actionsFromSuggestion: z.number().int(),
      soldAfterAction: z.number().int(),
      medianDaysToSale: z.number().nullable(),
      sufficientData: z.boolean(),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------
// Auth (dev stub) & telemetry
// ---------------------------------------------------------------------------------------------

export const DevLoginBody = z.object({ email: z.email() });
export const DevLoginResponse = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.string(),
  user: z.object({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    role: z.enum(['MANAGER', 'VIEWER']),
    dealership: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  }),
});

export const ClientEventBody = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('error'),
    message: z.string().max(2000),
    stack: z.string().max(8000).optional(),
    url: z.string().max(2000).optional(),
  }),
  z.object({
    type: z.literal('web-vital'),
    name: z.enum(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']),
    value: z.number().nonnegative(),
    url: z.string().max(2000).optional(),
  }),
]);
