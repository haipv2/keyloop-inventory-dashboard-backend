import { Prisma, type ActionSource, type ActionType, type VehicleAction, type VehicleStatus } from '@prisma/client';
import { trace } from '@opentelemetry/api';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import type { Db } from '../lib/prisma.js';
import type { Metrics } from '../observability/metrics.js';
import { LIVE_STATUSES } from '../repositories/vehicleRepository.js';

const tracer = trace.getTracer('inventory-api');

export interface RecordActionInput {
  dealershipId: string;
  userId: string;
  vehicleId: string;
  actionType: ActionType;
  note?: string | null;
  source: ActionSource;
  ruleId?: string | null;
  idempotencyKey: string;
}

export type ActionWithAuthor = VehicleAction & { author: { id: string; displayName: string } };

export interface RecordActionResult {
  action: ActionWithAuthor;
  /** True when an earlier request with the same Idempotency-Key already created this action. */
  replayed: boolean;
}

const withAuthor = { author: { select: { id: true, displayName: true } } } as const;

/**
 * ActionService (R3). Writing an action is a single transaction (§5.2):
 *   1. lock the vehicle row (`SELECT … FOR UPDATE`) scoped to the caller's dealership → 404 if not theirs;
 *   2. return the original action if this Idempotency-Key was already used (retries / double clicks);
 *   3. INSERT the append-only action and point `vehicles.latest_action_id` at it.
 * The row lock serialises concurrent writers per vehicle, so `latest_action_id` can never end up pointing
 * at an older action.
 */
export class ActionService {
  constructor(private readonly deps: { db: Db; metrics?: Metrics }) {}

  async record(input: RecordActionInput): Promise<RecordActionResult> {
    return tracer.startActiveSpan('ActionService.recordAction', async (span) => {
      span.setAttributes({ 'dealership.id': input.dealershipId, 'action.type': input.actionType });
      try {
        const result = await this.recordInTransaction(input).catch(async (err: unknown) => {
          // Two concurrent requests with the same key on *different* vehicles don't share a row lock;
          // the unique (created_by, idempotency_key) index makes the loser fail here — replay the winner.
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            const existing = await this.findByKey(input.userId, input.idempotencyKey);
            if (existing) return this.replay(existing, input);
          }
          throw err;
        });
        if (!result.replayed) {
          this.deps.metrics?.actionsLogged.inc({ action_type: input.actionType, source: input.source });
          if (input.source === 'SUGGESTED' && input.ruleId) {
            this.deps.metrics?.recommendationsAccepted.inc({ rule: input.ruleId });
          }
        }
        span.setAttribute('action.replayed', result.replayed);
        return result;
      } finally {
        span.end();
      }
    });
  }

  async history(dealershipId: string, vehicleId: string): Promise<ActionWithAuthor[]> {
    const vehicle = await this.deps.db.vehicle.findFirst({
      where: { id: vehicleId, dealershipId },
      select: { id: true },
    });
    if (!vehicle) throw new NotFoundError('Vehicle');
    return this.deps.db.vehicleAction.findMany({
      where: { vehicleId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: withAuthor,
    });
  }

  private async recordInTransaction(input: RecordActionInput): Promise<RecordActionResult> {
    return this.deps.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; status: VehicleStatus }[]>`
        SELECT id, status FROM vehicles
        WHERE id = ${input.vehicleId}::uuid AND dealership_id = ${input.dealershipId}::uuid
        FOR UPDATE`;
      const vehicle = locked[0];
      if (!vehicle) throw new NotFoundError('Vehicle');

      const existing = await tx.vehicleAction.findUnique({
        where: { createdBy_idempotencyKey: { createdBy: input.userId, idempotencyKey: input.idempotencyKey } },
        include: withAuthor,
      });
      if (existing) return this.replay(existing, input);

      if (!LIVE_STATUSES.includes(vehicle.status)) {
        throw new ConflictError(
          'VEHICLE_NOT_IN_STOCK',
          `Actions can only be logged for vehicles in stock (vehicle is ${vehicle.status})`,
        );
      }

      // Timestamp taken AFTER the row lock is held (clock_timestamp(), not now() = transaction start), so
      // created_at order always matches lock order and the latest pointer is also the newest row.
      const [{ ts }] = await tx.$queryRaw<[{ ts: Date }]>`SELECT clock_timestamp() AS ts`;

      const action = await tx.vehicleAction.create({
        data: {
          createdAt: ts,
          vehicleId: input.vehicleId,
          createdBy: input.userId,
          actionType: input.actionType,
          note: input.note ?? null,
          source: input.source,
          ruleId: input.ruleId ?? null,
          idempotencyKey: input.idempotencyKey,
        },
        include: withAuthor,
      });
      await tx.vehicle.update({ where: { id: input.vehicleId }, data: { latestActionId: action.id } });
      return { action, replayed: false };
    });
  }

  private findByKey(userId: string, idempotencyKey: string) {
    return this.deps.db.vehicleAction.findUnique({
      where: { createdBy_idempotencyKey: { createdBy: userId, idempotencyKey } },
      include: withAuthor,
    });
  }

  /** A key may only be replayed with the same request; reusing it for a different request is a client bug. */
  private replay(existing: ActionWithAuthor, input: RecordActionInput): RecordActionResult {
    const same =
      existing.vehicleId === input.vehicleId &&
      existing.actionType === input.actionType &&
      (existing.note ?? null) === (input.note ?? null) &&
      existing.source === input.source &&
      (existing.ruleId ?? null) === (input.ruleId ?? null);
    if (!same) {
      throw new ConflictError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    }
    return { action: existing, replayed: true };
  }
}
