
-- CreateEnum
CREATE TYPE "VehicleStatus" AS ENUM ('IN_STOCK', 'RESERVED', 'SOLD', 'REMOVED');

-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('PRICE_REDUCTION_PLANNED', 'PROMOTION', 'TRANSFER_TO_BRANCH', 'SEND_TO_AUCTION', 'HOLD', 'OTHER');

-- CreateEnum
CREATE TYPE "ActionSource" AS ENUM ('MANUAL', 'SUGGESTED');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('MANAGER', 'VIEWER');

-- CreateTable
CREATE TABLE "dealerships" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Europe/London',
    "last_synced_at" TIMESTAMPTZ(3),
    "floorplan_rate_pct" DECIMAL(5,2) NOT NULL DEFAULT 6.5,
    "daily_overhead" DECIMAL(10,2) NOT NULL DEFAULT 8,
    "currency" CHAR(3) NOT NULL DEFAULT 'GBP',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dealerships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_users" (
    "id" UUID NOT NULL,
    "dealership_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "dealership_id" UUID NOT NULL,
    "dms_stock_id" TEXT NOT NULL,
    "stock_number" TEXT NOT NULL,
    "vin" TEXT NOT NULL,
    "make" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "trim" TEXT,
    "model_year" INTEGER NOT NULL,
    "mileage" INTEGER NOT NULL,
    "color" TEXT,
    "list_price" DECIMAL(12,2) NOT NULL,
    "stocked_at" DATE NOT NULL,
    "sold_at" DATE,
    "status" "VehicleStatus" NOT NULL DEFAULT 'IN_STOCK',
    "latest_action_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_actions" (
    "id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "action_type" "ActionType" NOT NULL,
    "note" VARCHAR(1000),
    "idempotency_key" VARCHAR(128) NOT NULL,
    "source" "ActionSource" NOT NULL DEFAULT 'MANUAL',
    "rule_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_benchmarks" (
    "id" UUID NOT NULL,
    "dealership_id" UUID,
    "make" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "median_days_to_sell" INTEGER NOT NULL,
    "p75_days_to_sell" INTEGER NOT NULL,
    "sample_size" INTEGER NOT NULL,
    "computed_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "model_benchmarks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dealerships_code_key" ON "dealerships"("code");

-- CreateIndex
CREATE UNIQUE INDEX "app_users_email_key" ON "app_users"("email");

-- CreateIndex
CREATE INDEX "app_users_dealership_id_idx" ON "app_users"("dealership_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_latest_action_id_key" ON "vehicles"("latest_action_id");

-- CreateIndex
CREATE INDEX "vehicles_dealership_id_status_stocked_at_idx" ON "vehicles"("dealership_id", "status", "stocked_at");

-- CreateIndex
CREATE INDEX "vehicles_dealership_id_make_model_idx" ON "vehicles"("dealership_id", "make", "model");

-- CreateIndex
CREATE INDEX "vehicles_dealership_id_vin_idx" ON "vehicles"("dealership_id", "vin");

-- CreateIndex
CREATE INDEX "vehicles_dealership_id_stock_number_idx" ON "vehicles"("dealership_id", "stock_number");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_dealership_id_dms_stock_id_key" ON "vehicles"("dealership_id", "dms_stock_id");

-- CreateIndex
CREATE INDEX "vehicle_actions_vehicle_id_created_at_idx" ON "vehicle_actions"("vehicle_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_actions_created_by_idempotency_key_key" ON "vehicle_actions"("created_by", "idempotency_key");

-- CreateIndex
CREATE INDEX "model_benchmarks_make_model_idx" ON "model_benchmarks"("make", "model");

-- AddForeignKey
ALTER TABLE "app_users" ADD CONSTRAINT "app_users_dealership_id_fkey" FOREIGN KEY ("dealership_id") REFERENCES "dealerships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_dealership_id_fkey" FOREIGN KEY ("dealership_id") REFERENCES "dealerships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_latest_action_id_fkey" FOREIGN KEY ("latest_action_id") REFERENCES "vehicle_actions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_actions" ADD CONSTRAINT "vehicle_actions_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_actions" ADD CONSTRAINT "vehicle_actions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "app_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_benchmarks" ADD CONSTRAINT "model_benchmarks_dealership_id_fkey" FOREIGN KEY ("dealership_id") REFERENCES "dealerships"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written guards (not expressible in the Prisma schema)
-- ---------------------------------------------------------------------------

-- Actions are an append-only audit trail (§3.1): forbid UPDATE / DELETE at the database level,
-- so even a buggy code path or a manual psql session cannot rewrite history.
CREATE FUNCTION vehicle_actions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'vehicle_actions is append-only (% is not allowed)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER vehicle_actions_no_update_delete
  BEFORE UPDATE OR DELETE ON "vehicle_actions"
  FOR EACH ROW EXECUTE FUNCTION vehicle_actions_append_only();

-- A suggested action must say which rule it came from (feedback loop, §4.2).
ALTER TABLE "vehicle_actions"
  ADD CONSTRAINT "vehicle_actions_suggested_has_rule"
  CHECK ("source" = 'MANUAL' OR "rule_id" IS NOT NULL);

ALTER TABLE "vehicles"
  ADD CONSTRAINT "vehicles_price_non_negative" CHECK ("list_price" >= 0),
  ADD CONSTRAINT "vehicles_mileage_non_negative" CHECK ("mileage" >= 0),
  ADD CONSTRAINT "vehicles_sold_after_stocked" CHECK ("sold_at" IS NULL OR "sold_at" >= "stocked_at");

-- Group-wide benchmarks have dealership_id NULL; one row per (dealership|group, make, model).
CREATE UNIQUE INDEX "model_benchmarks_scope_make_model_key"
  ON "model_benchmarks" ("dealership_id", "make", "model") NULLS NOT DISTINCT;
