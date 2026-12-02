# The Intelligent Inventory Dashboard — Backend Service

A REST API that gives dealership managers a near real-time view of their vehicle stock, flags **aging stock**
(> 90 days), records the **actions** taken on it, and tells them **what needs attention and what to do next**.

This is **Part 2** of the assignment. I chose to build the **backend** (Node.js 22 · TypeScript · Fastify 5 ·
PostgreSQL 16 · Prisma 6). The client side is stubbed with an **OpenAPI 3.1 contract**, a **cURL smoke-test
harness** and an **`.http` request collection**. The architecture behind it is in
[docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) (Part 1).

| Requirement | Implemented as |
| --- | --- |
| **R1** Inventory visualisation: filterable list | `GET /api/v1/vehicles`: filters by make, model, age range, aging-only, status and VIN/stock-number search. Sort on whitelisted fields, offset pagination with total. `GET /vehicles/facets` feeds the filter dropdowns. |
| **R2** Aging stock (> 90 days) | `daysInStock` is **derived by the database** from `stocked_at` and the dealership-local "today" (nothing stored, so it never goes stale). Every vehicle has an `isAging` flag. `?aging=true` filters to aging stock. `GET /inventory/summary` returns the KPIs: aging count, %, average age, age buckets, holding cost and data freshness. |
| **R3** Log and persist an action | `POST /vehicles/:id/actions` writes to an append-only history (enforced by a DB trigger) and updates the latest-action pointer in the same transaction under a row lock. It needs an `Idempotency-Key`, is MANAGER-only, and is tenant-scoped. `GET /vehicles/:id/actions` returns the timeline. |
| **"Intelligent"** (design §4) | Risk tiers with early warning against model benchmarks, holding cost, a prioritised attention queue (`GET /insights/attention`), explainable suggested actions (versioned rules RULE-1…4), and action effectiveness (`GET /insights/action-effectiveness`). |

---

## 1. Quick start (Docker — one command)

Prerequisites: **Docker** with Compose v2. Ports used: `3000` (API) and `5440` (Postgres).

```bash
docker compose up -d --build        # postgres → migrate + seed (one-shot) → api
./backend/examples/smoke.sh         # 20 end-to-end checks against the running API (needs Node for JSON parsing)
```

- API: <http://localhost:3000/api/v1>
- Interactive API docs (Swagger UI): <http://localhost:3000/docs>
- Health: `/healthz`, `/readyz` · Prometheus metrics: `/metrics`

The seed creates a **fictional** dealer group ("Northgate Motor Group": London `LDN`, Manchester `MAN`,
Leeds `LDS`). It includes about 180 live vehicles per rooftop across every risk tier, 12 months of sales
history (used for benchmarks), and action history. All dates are relative to today. Dev logins:

| Email | Role |
| --- | --- |
| `manager.ldn@example.com` / `manager.man@example.com` / `manager.lds@example.com` | MANAGER (view + log actions) |
| `viewer.ldn@example.com` | VIEWER (read-only) |

Optional extras:

```bash
# Observability: Grafana (http://localhost:3001) — centralised logs (Loki) + traces (Tempo) + metrics (Prometheus),
# cross-linked (log line → trace, span → logs). Alloy ships container logs and receives OTLP; Jaeger
# (http://localhost:16686) and Prometheus (http://localhost:9090, alert rules) stay available on their own.
OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy:4318 docker compose --profile observability up -d

# DMS import job: a partial feed with 2 deliberately invalid rows → 4 upserted, 2 rejected (exit code 2)
docker compose --profile jobs run --rm importer --dealership LDN --file data/sample-feed-ldn.csv --partial
# The same file as a *complete* snapshot → the mass-removal guard aborts and nothing is applied (exit code 1)
docker compose --profile jobs run --rm importer --dealership LDN --file data/sample-feed-ldn.csv

# Nightly benchmark job (median / p75 days-to-sell per make/model, per dealership and group-wide)
docker compose --profile jobs run --rm benchmarks

docker compose down            # stop (data is kept in ./db-data)
rm -rf db-data                 # wipe the database
```

> "Data as of" turns stale (`dataIsStale: true`) 60 minutes after the last DMS sync. That is intended: in a
> long-running demo, run the importer to refresh it.

## 2. Local development (without containerising the API)

Prerequisites: **Node.js 22** and **npm**. Docker is used only for Postgres and the integration tests.

```bash
docker compose up -d db migrate         # database on localhost:5440, migrated + seeded
cd backend
npm ci
cp .env.example .env                    # defaults point at localhost:5440
npx prisma generate
npm run dev                             # http://localhost:3000, reloads on change (pipe to `npx pino-pretty` for readable logs)
```

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the API with live reload (`tsx watch`) |
| `npm run build` / `npm start` | Compile to `dist/` and run it (OpenTelemetry preloaded via `--import`) |
| `npm run typecheck` | `tsc --noEmit` (strict, `noUncheckedIndexedAccess`) |
| `npm test` | All tests (unit + integration) |
| `npm run test:unit` / `npm run test:integration` | One suite |
| `npm run test:coverage` | Tests + V8 coverage report (`coverage/index.html`) |
| `npm run db:migrate` | Apply migrations (`prisma migrate deploy`) |
| `npm run db:seed` / `npm run db:reset` | Seed demo data (skipped if data exists) / wipe and re-seed |
| `npm run import -- --dealership LDN --file data/sample-feed-ldn.csv --partial` | Run the DMS import |
| `npm run benchmarks` | Recompute model benchmarks |
| `npm run openapi` | Regenerate [docs/openapi.json](docs/openapi.json) from the route schemas |

## 3. Testing

```bash
cd backend
npm test                 # 111 tests: unit (~1 s) + integration (~30 s, includes container start-up)
npm run test:coverage    # ≈ 92 % lines / 86 % branches
```

- **Unit tests** ([backend/test/unit](backend/test/unit)) cover the pure business logic with a fixed clock and
  fixed data: the aging rule including the day-90/91 boundary, timezones around midnight and DST, risk tiers
  and early warning, benchmark fallback, holding-cost arithmetic, priority scoring, every recommendation rule
  and their ordering, action effectiveness, import-row validation and config validation.
- **Integration tests** ([backend/test/integration](backend/test/integration)) run the real app via
  `fastify.inject` against a **real PostgreSQL 16** started by **Testcontainers** and migrated with the real
  migrations. No mocks, so the aging SQL, indexes, constraints and triggers are what is actually verified.
  They cover:
  - filters, sorting and pagination
  - DB-computed aging that changes as the clock moves
  - dealership timezones
  - KPI numbers
  - **tenant isolation** (read and write)
  - RBAC
  - idempotent retries and concurrent double-submits
  - concurrent writers (the latest pointer stays correct)
  - the append-only trigger
  - the attention queue, effectiveness and benchmarks
  - every import safeguard (rejected rows, the mass-removal guard, an empty feed, partial vs complete)
  - health, metrics, request IDs and the OpenAPI document

  Docker must be running. To use an existing **empty, disposable** database instead:
  `TEST_DATABASE_URL=postgresql://… npm run test:integration`.
- **End-to-end smoke test**: [backend/examples/smoke.sh](backend/examples/smoke.sh) drives the deployed API
  over HTTP with cURL, following the manager journey. `BASE_URL=… ./backend/examples/smoke.sh` targets any
  environment.
- **CI**: [.github/workflows/backend.yml](.github/workflows/backend.yml) runs typecheck, tests with coverage,
  build, and the Docker image build on every PR.

## 4. API

The full contract is [docs/openapi.json](docs/openapi.json), generated from the same Zod schemas that
validate requests and serialise responses, so the docs cannot drift from the code. Browse it at `/docs`. For
step-by-step requests see [backend/examples/requests.http](backend/examples/requests.http) (VS Code REST
Client / JetBrains).

| Method & path | Purpose |
| --- | --- |
| `POST /api/v1/auth/dev-login` `{ email }` | **Dev only.** Issues a JWT for a seeded user. Stands in for SSO/OIDC (A4) and cannot be enabled in production. |
| `GET /api/v1/vehicles?make=&model=&minAgeDays=&maxAgeDays=&aging=&status=&q=&sort=daysInStock:desc&page=&pageSize=` | Inventory list (R1, R2). Each vehicle includes insight fields. |
| `GET /api/v1/vehicles/facets` | Makes → models with counts |
| `GET /api/v1/vehicles/:id` | Detail: latest action, risk tier, holding cost, benchmark, suggestion |
| `GET /api/v1/vehicles/:id/actions` | Action history, newest first (R3) |
| `POST /api/v1/vehicles/:id/actions` + `Idempotency-Key` header | Log an action (R3) → `201`. A retry with the same key returns the original action (`Idempotent-Replayed: true`). |
| `GET /api/v1/inventory/summary` | KPI header |
| `GET /api/v1/insights/attention?limit=20` | "Needs attention" queue |
| `GET /api/v1/insights/action-effectiveness` | Outcome per action type and per suggestion rule |
| `POST /api/v1/telemetry/client-events` | SPA errors and web-vitals (§7.4) |

```bash
API=http://localhost:3000/api/v1
TOKEN=$(curl -s -X POST $API/auth/dev-login -H 'content-type: application/json' \
  -d '{"email":"manager.ldn@example.com"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')

curl -s "$API/inventory/summary" -H "authorization: Bearer $TOKEN"
curl -s "$API/vehicles?aging=true&make=Ford&sort=daysInStock:desc&pageSize=10" -H "authorization: Bearer $TOKEN"
curl -s "$API/insights/attention?limit=5" -H "authorization: Bearer $TOKEN"

curl -s -X POST "$API/vehicles/<vehicle-id>/actions" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" \
  -d '{"actionType":"PRICE_REDUCTION_PLANNED","note":"Reduce by £750","source":"SUGGESTED","ruleId":"RULE-3"}'
```

An example vehicle from the list (trimmed):

```json
{
  "stockNumber": "LDN00484", "make": "Volkswagen", "model": "Golf", "listPrice": 21350,
  "stockedAt": "2026-05-13", "daysInStock": 197, "isAging": true, "ageBucket": "90+",
  "latestAction": null, "riskTier": "CRITICAL", "priorityScore": 81,
  "holdingCost": { "daily": 12.8, "total": 2522, "currency": "GBP" },
  "reasons": [
    { "code": "AGING_NO_PLAN", "label": "Aging, no plan" },
    { "code": "SLOWER_THAN_MODEL", "label": "5.8× this model's usual time to sell" }
  ],
  "recommendation": {
    "actionType": "TRANSFER_TO_BRANCH", "ruleId": "RULE-2", "rulesetVersion": "2026.11.1",
    "reasons": ["Sells in 21 days at Northgate Motors Leeds vs 34 days here", "197 days in stock"]
  },
  "benchmark": { "scope": "DEALERSHIP", "medianDaysToSell": 34, "p75DaysToSell": 38, "sampleSize": 27 }
}
```

Every error uses one envelope, and `requestId` is also returned in the `X-Request-Id` header:
`{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [...], "requestId": "…" } }`.
Status codes: `400` validation · `401` no/invalid token · `403` VIEWER writing · `404` not found **or another
dealership's vehicle** · `409` sold vehicle / Idempotency-Key reused for a different request · `429` rate limited.

## 5. Project structure

```text
backend/
  prisma/schema.prisma, migrations/   data model + SQL migration (incl. append-only trigger, CHECKs, partial unique)
  src/
    config/insights.ts                insights thresholds & weights (tiers, RULE-1…4 cut-offs, priority weights)
    repositories/                     all SQL; every query filtered by dealership_id (tenant isolation lives here)
    services/agingService.ts          AgingService — the ONE owner of the aging rule (pure, injectable clock)
    services/insightsRules.ts         insights rule engine — tiers, holding cost, priority, RULE-1…4, effectiveness (pure)
    services/                         Inventory / Insights / Action services (orchestration, transactions, spans)
    routes/v1.ts, schemas/api.ts      HTTP layer + Zod contract (validation, serialisation, OpenAPI)
    plugins/                          auth & tenancy guard, error envelope, request metrics + trace enrichment
    observability/                    Prometheus catalogue, business-gauge refresher
    jobs/                             DMS importer (with safeguards), benchmark job
    cli/                              import / benchmarks / seed / openapi entrypoints
    app.ts, server.ts, tracing.ts     composition root, process lifecycle, OpenTelemetry bootstrap
  test/unit, test/integration         Vitest suites (Testcontainers Postgres for integration)
  examples/smoke.sh, requests.http    client-side stub / test harness
docker-compose.yml, ops/              local stack, Prometheus scrape config + alert rules
docs/SYSTEM_DESIGN.md, openapi.json   Part 1 design, generated API contract
```

## 6. Building for the future

#### Scalability

- The API is stateless (JWT, no session), so it scales horizontally behind a load balancer. The connection
  pool is sized through `connection_limit` in `DATABASE_URL`.
- The scaling path is in design §9.3: read replica → summary cache → keyset pagination → partitioning by
  dealership. Each step is triggered by a metric, and none changes the API.

#### Performance

- Queries match the composite indexes: `(dealership_id, status, stocked_at)` covers list, aging filter and
  age sort; `(dealership_id, make, model)` covers facets.
- Age filters are range predicates on `stocked_at`, never a function on the column.
- A list page costs a constant number of queries: page, count, benchmarks and action facts. No N+1.
- The attention queue is pre-filtered in SQL to vehicles that could possibly qualify.
- Measured locally: list p50 ≈ 10 ms on the seeded data.

#### Reliability

- Idempotent writes (`Idempotency-Key` plus a unique index) also handle concurrent double-submits.
- A row lock serialises writers per vehicle. The action timestamp is taken *after* the lock is held, so the
  latest pointer is always the newest row.
- The append-only rule is enforced by the database itself (a trigger), not just by code.
- Import safeguards: a per-dealership transaction, row-level rejection, a mass-removal guard, and honest
  staleness reporting.
- Graceful shutdown drains in-flight requests. Readiness checks the DB and that migrations are applied.
- Config is validated at startup, and the dev login is refused when `NODE_ENV=production`.

#### Maintainability

- Layered modular monolith. Business rules are pure functions with no I/O, unit-tested with a fixed clock.
- One Zod schema per contract drives validation, serialisation and OpenAPI.
- Strict TypeScript.
- The rule set is versioned (`rulesetVersion`), and all thresholds and weights live in one config object.

#### Observability

- Structured pino logs carry `requestId`, `traceId`/`spanId`, `dealershipId` and `userId` (pseudonymous,
  never the email). Authorization headers and emails are redacted. Slow queries (> 200 ms) are logged at
  `warn`.
- Prometheus RED metrics per route template, a DB query histogram, and business gauges: aging vehicles,
  aging without a plan, last import time, suggestions shown vs accepted per rule. Gauges are refreshed on a
  timer, never on scrape.
- OpenTelemetry traces cover HTTP → service spans → Prisma/SQL (verified in Jaeger).
- Prometheus alert rules for error-budget burn, p95 latency, stale DMS import and aging stock without a plan.

### Deviations from the design document, and what is not built

- **Frontend** (React SPA) is not built, per the assignment. It is stubbed by the OpenAPI contract, the smoke
  harness and the `.http` collection. The API includes what the SPA needs (facets, summary,
  `telemetry/client-events`).
- **SSO / OIDC** is stubbed by `POST /auth/dev-login`, which signs tokens for seeded users. Swapping in an
  OIDC provider only changes token verification in `plugins/auth.ts`.
- **Observability stack**: compose ships Grafana + Loki + Tempo + Prometheus, with Grafana Alloy in the
  OTel Collector role from §2.2 (it tails container stdout into Loki and fans OTLP traces out to Tempo and
  Jaeger). No backend change was needed: logs are pino JSON on stdout and traces use OTLP, so pointing at a
  SaaS backend instead is still a config change. A provisioned dashboard, "Inventory API — Logs & Traces",
  is Grafana's home page.
- **Scheduling**: the importer and benchmark job are run-on-demand containers here. In production they would
  be a cron or scheduler.
- **Additions beyond the design**:
  - a "plan in progress" guard: no new suggestion while an action logged less than 14 days ago is still in
    play, which stops the system nagging a manager who just acted
  - a `byRule` outcome breakdown in action effectiveness
  - `dealerships.code` and `currency` columns
  - `app_users.display_name`
  - health endpoints at the root rather than under `/api/v1`
- **Not implemented**: Phase-2 intelligence (I6 ML prediction, I7 LLM brief), per-dealership threshold
  overrides (thresholds are global config today), and SSE push (polling is the MVP per §5.4).

---

## 7. AI Collaboration Narrative

I built this service with **Claude Code** (an agentic coding assistant working directly in the repository).
I used it as a fast implementer that I directed and checked, not as an oracle. This section describes how I
guided it, how I verified and refined its output, and how I made sure of the final quality.

### 7.1 Strategy: give the AI a precise spec and a small set of fixed decisions

- **Spec first, code second.** Part 1 produced [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): requirements
  mapped to endpoints, a data model, sequence diagrams, recommendation rules with exact thresholds, and an
  observability catalogue. The implementation prompt was simply "read the design doc, then implement Part 2".
  Because the design already settled every important question (age from `stocked_at`, append-only actions,
  tenancy from the token, idempotency, import safeguards), the AI's job was translation, not invention.
  That is where it is most reliable.
- **Repository context.** `CLAUDE.md` and `.claude/PROJECT.md` / `.claude/.env` give the assistant the brief and
  the declared stack, so its choices stayed inside React/Node/TypeScript and the project's conventions.
- **Explicit constraints.**
  - Pin to stable, well-known majors: Prisma 6, TypeScript 5.9, Vitest 4. The registry's newest majors were
    brand new (Prisma 7/8-rc, TypeScript 7), and the assistant's knowledge of their APIs would be weaker.
  - No infrastructure the scale doesn't justify: no Redis, no queue, no microservices.
  - Pure domain modules with an injected clock, so the core rules can be tested deterministically.
  - Raw SQL for the aging and aggregate queries, so "today" is a parameter rather than the DB's
    `current_date`.

### 7.2 Verifying and refining the output

I did not take any generated code on trust. Each layer was checked against reality before moving on:

1. **The compiler as the first reviewer.** Strict TypeScript with `noUncheckedIndexedAccess` caught contract
   drift early. For example, it flagged the summary's age buckets being typed `string` instead of the enum.
2. **Running the real system.**
   - I ran the stack in Docker and exercised every endpoint with cURL: happy paths, 400/401/403/404/409, a
     replayed `Idempotency-Key`, and a key reused with a different body.
   - I ran the importer against a feed with deliberately bad rows, then as a "complete" snapshot to confirm
     the mass-removal guard aborts.
   - I looked at real traces in Jaeger and real metrics in Prometheus instead of assuming the
     instrumentation worked.
3. **Tests against a real database.** Integration tests use Testcontainers Postgres and the real migrations,
   because the riskiest logic (aging arithmetic, timezone handling, locking, the append-only trigger) lives
   in SQL, and mocks would have hidden exactly those bugs.
4. **Testing the tests.** I made deliberate mutations to confirm the suite catches regressions:
   - changing the aging rule from `>` to `>=` failed 4 tests
   - removing the `dealership_id` filter from the vehicle-detail query failed the tenant-isolation test

   Both were reverted.
5. **Reviewing the domain behaviour, not just the code.** Reading real output against the seeded data
   surfaced issues no test had asked about yet. Each one was fixed and then pinned with a test:
   - **A race condition in the action write path.** `created_at` defaulted to the *transaction start* time,
     while writers are serialised by the row lock. A transaction that started first but got the lock second
     would become the "latest" action while carrying an *older* timestamp. Fix: take `clock_timestamp()`
     after the lock is acquired. Covered by the concurrent-writers test.
   - **A product gap in the recommendations.** Right after a manager logged "Transfer to branch", the same
     vehicle still suggested "Transfer to branch". I added the "plan in progress" rule (no new suggestion for
     14 days after an action) and tests for it.
   - **A false positive in my own test harness.** The smoke script's `[[ a == b ]] && check …` silently
     passed on a mismatch under `set -e`. It was rewritten to compare values explicitly.
   - **A security default.** `trustProxy: true` would let a client spoof `X-Forwarded-For` and dodge the rate
     limiter when no proxy is in front. It is now opt-in config.
   - **Small but real issues:** Fastify deprecation warnings (moved to `logController`), the "request
     completed" log line missing `dealershipId` (the reply logger was not re-bound), compose building the
     same image four times, and an npm peer-resolution crash (worked around with `legacy-peer-deps`).

### 7.3 Ensuring the final quality

- **Traceability:** every endpoint, rule and safeguard points back to a section of the design (comments cite
  §-numbers). Deviations are listed explicitly above rather than hidden.
- **Gates that must pass:** `npm run typecheck`, 111 unit and integration tests (≈ 92 % line coverage, with
  the business-rule modules near 100 %), the 20-check smoke test against the containerised build, and the
  same steps in CI.
- **Human ownership:** I reviewed the generated code for the things AI assistants commonly get subtly wrong:
  - tenant scoping on *every* query, including the write path
  - SQL injection (all values are parameterised, `ORDER BY` comes from a whitelist, `LIKE` wildcards are
    escaped)
  - off-by-one errors at the aging boundary and in timezones
  - transaction and locking semantics
  - secrets in logs

  Anything I could not verify was taken out or recorded as a known limitation.
