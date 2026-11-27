import type { z } from 'zod';
import type { ActionDto, VehicleDto } from '../schemas/api.js';
import type { ActionWithAuthor } from '../services/actionService.js';
import type { EnrichedVehicle } from '../services/inventoryService.js';

/** Maps domain objects to the public API shape. Keeps persistence details (e.g. Prisma types) out of the contract. */
export function toVehicleDto({ vehicle: v, isAging, ageBucket, insight }: EnrichedVehicle): z.output<typeof VehicleDto> {
  return {
    id: v.id,
    dmsStockId: v.dmsStockId,
    stockNumber: v.stockNumber,
    vin: v.vin,
    make: v.make,
    model: v.model,
    trim: v.trim,
    modelYear: v.modelYear,
    mileage: v.mileage,
    color: v.color,
    listPrice: v.listPrice,
    status: v.status,
    stockedAt: v.stockedAt,
    soldAt: v.soldAt,
    daysInStock: v.daysInStock,
    isAging,
    ageBucket,
    latestAction: v.latestAction
      ? {
          id: v.latestAction.id,
          actionType: v.latestAction.actionType,
          note: v.latestAction.note,
          source: v.latestAction.source,
          ruleId: v.latestAction.ruleId,
          createdAt: v.latestAction.createdAt.toISOString(),
          createdBy: { id: v.latestAction.createdById, displayName: v.latestAction.createdByName },
        }
      : null,
    riskTier: insight?.riskTier ?? null,
    holdingCost: insight?.holdingCost ?? null,
    priorityScore: insight?.priorityScore ?? null,
    reasons: insight?.reasons ?? [],
    recommendation: insight?.recommendation ?? null,
    benchmark: insight?.benchmark ?? null,
  };
}

export function toActionDto(a: ActionWithAuthor): z.output<typeof ActionDto> {
  return {
    id: a.id,
    vehicleId: a.vehicleId,
    actionType: a.actionType,
    note: a.note,
    source: a.source,
    ruleId: a.ruleId,
    createdAt: a.createdAt.toISOString(),
    createdBy: { id: a.author.id, displayName: a.author.displayName },
  };
}
