# System Design Document — The Intelligent Inventory Dashboard

| | |
| --- | --- |
| **Version** | 1.3 — added §4 Intelligence Layer (what makes the dashboard "intelligent") |
| **Date** | 2026-11-26 |
| **Scope** | Part 1 — System Design |
| **Status** | Proposed |

---

## 1. Problem & Goals

Dealership managers need a near real-time view of their vehicle stock so they can act on cars that are not
selling. The system must deliver the three core requirements below, and — because it is an *intelligent*
dashboard — go beyond listing stock to telling managers what needs attention and what to do about it (§4):

| # | Requirement | How the design meets it |
| --- | --- | --- |
| R1 | **Inventory visualization** — filterable list of all vehicles in a dealership (make, model, age, …) | Paginated, server-side filtered `GET /vehicles` endpoint backed by indexed PostgreSQL queries; data table UI with filter bar synced to the URL |
| R2 | **Aging stock identification** — automatically flag vehicles in stock > 90 days | `days_in_stock` computed by the database at query time from `stocked_at` (never stale); aging threshold is configuration, not code; dedicated KPI cards, "Aging" badge and quick filter |
| R3 | **Actionable insights** — log and persist a status / proposed action per aging vehicle | Append-only `vehicle_actions` table (full history + audit), latest action denormalised onto the list view; `POST /vehicles/:id/actions` |
| I | **"Intelligent"** (product name; not specified further) | Intelligence layer (§4): early-warning risk tiers, holding cost, prioritised attention queue, explainable suggested actions, action-effectiveness feedback; ML prediction and an LLM brief in Phase 2 |

### Non-functional goals

- **Freshness:** inventory changes are visible to managers within ~60 s; a manager's own action is visible
  immediately.
- **Performance:** list queries p95 < 300 ms for a dealership with up to ~10k vehicles.
- **Correctness of "aging":** derived from a single source of truth (`stocked_at`) so it can never drift.
- **Tenant isolation:** a manager only ever sees their own dealership's data.
- **Operability:** every request is traceable end-to-end; logs, metrics and traces are correlated.
- **Simplicity:** one deployable backend + one static frontend + one database. No infrastructure that the
  scale does not justify.

### 1.1 Assumptions & Clarifications

Only points that are unclear in the brief, or that would block the design if left open, are listed here.
Rather than wait on them, each one has been **decided based on how comparable dealership inventory / DMS
tools commonly handle it today**, and the design proceeds on that basis. The last column is the question
sent to the client for **sign-off**; a "no" changes only one isolated piece (a config value, an enum, a filter or one service), not the architecture.

| # | Unclear point | Decision | Basis — common practice in similar systems | Confirm with client |
| --- | --- | --- | --- | --- |
| A1 | What "age" of a vehicle means | **Days in stock** = whole calendar days since the vehicle's **stock-in date** (`stocked_at`), in the dealership's timezone. | Dealer inventory tools universally measure aging as *days in stock / days on lot* from stock-in, because that is what drives floor-plan interest and depreciation. Model year is a separate attribute. | "Age is counted from the stock-in date recorded in the DMS — correct?" |
| A2 | Which vehicles count as "inventory" | List and KPIs include **`IN_STOCK` and `RESERVED`** vehicles only. `SOLD` / `REMOVED` are hidden by default but retained (with history) and reachable via the status filter. | Standard "live stock" views exclude sold units; sold units are kept for turn-rate reporting. | "Should reserved / deposit-taken vehicles still count towards aging stock?" |
| A3 | Tenancy — "a dealership's inventory" | **Multi-dealership**; each user is assigned to **one** dealership (rooftop) and sees only its stock. | Dealer-group systems are multi-rooftop with per-site data scoping; group-wide views are a separate role. | "Do any managers oversee several dealerships and need a combined view?" |
| A4 | Who the users are / login | Roles **`MANAGER`** (view + log actions) and **`VIEWER`** (read-only). Login via the group's **SSO (OIDC)**; stubbed with seeded users + JWT for the assignment. | Enterprise dealer software integrates with the group's identity provider; two-role RBAC is the usual minimum. | "Which identity provider should we integrate with, and who besides managers needs access?" |
| A5 | Meaning of "real-time overview" | **Near real-time**: data refreshes every **60 s** and on focus; a manager's own actions appear immediately. | Inventory dashboards typically refresh on a minute-level cadence, in line with DMS sync intervals; push is reserved for high-frequency data. | "Is a refresh of up to 1 minute acceptable?" |
| A6 | Where vehicle data comes from | The **DMS is the system of record**; the dashboard reads vehicles via a scheduled sync (every **15 min**) and never edits them. Assignment uses a seed / import script. | Dashboards/BI layers sit on top of the DMS rather than duplicating vehicle master data; periodic sync (5–15 min) is the common integration pattern. | "Which DMS / export format and sync frequency is available?" |
| A7 | Which filters are needed ("e.g. make, model, age") | **Make, model** (dependent on make), **age range**, **aging-only** toggle, **status**, **VIN / stock-number search**; sort by days in stock, price, year, mileage. Age buckets **0–30 / 31–60 / 61–90 / 90+**. | These are the standard filters and the standard 30-day aging buckets in dealer inventory screens. | "Any other filters needed (e.g. new vs used, body type, location)?" |
| A8 | What "status or proposed action" looks like | **Predefined action type** — `PRICE_REDUCTION_PLANNED`, `PROMOTION`, `TRANSFER_TO_BRANCH`, `SEND_TO_AUCTION` (wholesale), `HOLD`, `OTHER` — **plus an optional note** (≤ 1,000 chars). Latest entry = current status. | These mirror the usual aged-stock remedies (reprice, promote, transfer, wholesale/auction); a fixed list keeps it reportable. | "Is this list of actions right for your process, or should dealerships define their own?" |
| A9 | History vs overwrite of actions | **Append-only history** (who, what, when); the latest action is shown in the list, the full timeline on the vehicle. | Audit trails on stock decisions are standard and expected for management review. | "Is a full history required, or only the current status?" |
| A10 | Scale | Designed for **~10k vehicles per dealership**, **hundreds of dealerships**, **tens of concurrent users per dealership**. | Typical size of a large dealer group; comfortably served by one PostgreSQL instance + stateless API replicas. | "What are the expected number of dealerships and vehicles per dealership?" |
| A11 | What "intelligent" means — the brief names it but defines nothing | **Explainable, advisory insights** in the MVP: risk tiers, holding cost, prioritised attention queue, rule-based suggested actions, action effectiveness (§4). ML prediction and an LLM weekly brief in Phase 2. | Current dealer tools offer "aged stock" alerts, holding-cost figures and pricing/stocking suggestions; managers trust suggestions they can see the reason for. | "Is advisory, explainable intelligence the expected scope? Can we use 12 months of sold-vehicle history and your floor-plan rate / holding-cost figures?" |

---

## 2. Architecture Diagram

### 2.1 Logical architecture

```mermaid
flowchart LR
    subgraph Client["Browser"]
        SPA["React SPA<br/>(Vite · TypeScript · TanStack Query · Ant Design)"]
    end

    subgraph Edge["Edge"]
        RP["Reverse proxy / static host<br/>(Nginx)"]
    end

    subgraph API["Backend — Node.js · TypeScript"]
        direction TB
        RT["HTTP layer<br/>Fastify routes + Zod validation"]
        AU["Auth & tenancy guard<br/>(JWT → dealershipId)"]
        SV["Domain services<br/>InventoryService · AgingService<br/>ActionService · InsightsService"]
        RP2["Repository layer<br/>Prisma ORM"]
        RT --> AU --> SV --> RP2
    end

    subgraph Data["Data"]
        PG[("PostgreSQL 16<br/>vehicles · vehicle_actions<br/>dealerships · users")]
    end

    subgraph Ingest["Ingestion (batch)"]
        DMS["DMS export / seed CSV"]
        IMP["Import job<br/>(Node CLI / cron)"]
        BJ["Benchmark job<br/>(nightly)"]
        DMS --> IMP
    end

    subgraph Obs["Observability"]
        OTC["OpenTelemetry Collector"]
        PROM["Prometheus"]
        TMP["Tempo / Jaeger<br/>(traces)"]
        LOKI["Loki<br/>(logs)"]
        GRAF["Grafana<br/>dashboards + alerts"]
        OTC --> TMP
        OTC --> LOKI
        PROM --> GRAF
        TMP --> GRAF
        LOKI --> GRAF
    end

    SPA -- "HTTPS / JSON (REST, OpenAPI)" --> RP
    RP -- "/api/*" --> RT
    RP -- "static assets" --> SPA
    RP2 -- "SQL (pooled)" --> PG
    IMP -- "upsert by DMS stock id" --> PG
    BJ -- "model_benchmarks" --> PG

    API -. "OTLP traces + logs" .-> OTC
    PROM -. "scrape /metrics" .-> API
    SPA -. "web-vitals + JS errors" .-> RT
```

### 2.2 Deployment view (local / assignment)

```mermaid
flowchart TB
    subgraph DC["docker compose"]
        FE["frontend<br/>nginx:alpine — built SPA, proxies /api"]
        BE["backend<br/>node:22-alpine"]
        DB[("postgres:16<br/>volume → ./db-data")]
        MG["migrate (one-shot)<br/>prisma migrate deploy + seed"]
        IM["importer + benchmark job (scheduled)<br/>DMS export → upsert · nightly benchmarks"]
        OT["otel-collector"]
        PR["prometheus"]
        GR["grafana (+ tempo, loki)"]
    end
    FE --> BE --> DB
    MG --> DB
    IM --> DB
    BE -.-> OT
    PR -.-> BE
    OT -.-> GR
    PR -.-> GR
```

The same containers map 1:1 to a managed cloud deployment (e.g. static SPA on a CDN/object storage, backend
on a container service with 2+ replicas, managed PostgreSQL, managed Grafana/OTel backend). The backend is
**stateless**, so it scales horizontally behind the load balancer.

---

## 3. Components

| Component | Role | Key responsibilities |
| --- | --- | --- |
| **React SPA** (`frontend/`) | Manager-facing dashboard | KPI header (total stock, aging count, % aging, avg days in stock) with a **"Data as of hh:mm"** indicator that turns amber when the last DMS sync is stale; filterable / sortable / paginated inventory table; "Aging only" quick filter and aging badges; vehicle detail drawer with action history; "Log action" form. Filter state lives in the URL so views are shareable and survive refresh. |
| **Server-state cache** (TanStack Query) | Keeps the UI fresh without a custom store | Caches query results per filter set, background refetch every 60 s and on window focus, optimistic update + cache invalidation after logging an action. |
| **Reverse proxy** (Nginx) | Single origin for the browser | Serves the built SPA, proxies `/api/*` to the backend (no CORS needed), gzip, cache headers, TLS termination in production. |
| **HTTP layer** (Fastify) | API contract | Route definitions, request/response validation with Zod schemas, OpenAPI document generation, consistent error envelope, request-ID generation. |
| **Auth & tenancy guard** | Isolation | Verifies JWT, resolves `dealershipId` + role, and injects it into every service call. Repositories **always** filter by `dealership_id` — the client never chooses which dealership it reads. |
| **InventoryService** | R1 | Builds filtered, sorted, paginated vehicle queries; returns facet values (distinct makes/models) for filter dropdowns. |
| **AgingService** | R2 | Single place that owns the aging rule (`days_in_stock > AGING_THRESHOLD_DAYS`, default 90). Resolves "today" in the **dealership's timezone** through an injectable clock and passes it to queries as a parameter, so the rule is deterministic and unit-testable. Computes summary KPIs and age buckets (0–30, 31–60, 61–90, 90+). |
| **ActionService** | R3 | Validates and records actions (status enum + free-text note), enforces "vehicle belongs to caller's dealership", serialises concurrent writes per vehicle, de-duplicates retries via `Idempotency-Key`, returns history. |
| **InsightsService** | Intelligence (§4) | Pure rules/statistics module: risk tier, holding cost, priority score, suggested next action with reasons, action effectiveness. |
| **Benchmark job** | Intelligence (§4) | Nightly: computes median / p75 days-to-sell per make/model per dealership (and group-wide) from the last 12 months of sales into `model_benchmarks`. |
| **Repository layer** (Prisma) | Persistence | Typed queries, migrations, connection pooling. Raw SQL used for the aggregate/aging query where it is clearer. |
| **PostgreSQL** | System of record | Vehicles, actions, dealerships, users. Indexes tuned for the filter patterns. |
| **Import job** | Data ingestion | Idempotent upsert of vehicles keyed by the DMS stock record (`dealership_id`, `dms_stock_id`) from a DMS export / seed file; marks vehicles no longer in a *complete* feed as `SOLD`/`REMOVED` (with safeguards, §5.3); records `dealerships.last_synced_at`. Runs on a schedule (e.g. every 15 min) in production. |
| **Observability stack** | Operations | Collects logs, metrics and traces; dashboards and alerts (see §7). |

### 3.1 Data model

```mermaid
erDiagram
    DEALERSHIP ||--o{ VEHICLE : stocks
    DEALERSHIP ||--o{ APP_USER : employs
    VEHICLE ||--o{ VEHICLE_ACTION : "has history"
    DEALERSHIP ||--o{ MODEL_BENCHMARK : "sales stats"
    APP_USER ||--o{ VEHICLE_ACTION : logs

    DEALERSHIP {
        uuid id PK
        string name
        string timezone "IANA, e.g. Europe/London"
        timestamptz last_synced_at "last successful DMS import"
        numeric floorplan_rate_pct "holding-cost input"
        numeric daily_overhead "holding-cost input"
    }
    VEHICLE {
        uuid id PK
        uuid dealership_id FK
        string dms_stock_id "UK with dealership_id"
        string stock_number
        string vin
        string make
        string model
        string trim
        int model_year
        int mileage
        string color
        numeric list_price
        date stocked_at "drives aging"
        date sold_at "outcome for insights"
        enum status "IN_STOCK | RESERVED | SOLD | REMOVED"
        uuid latest_action_id FK "denormalised for list view"
        timestamptz updated_at
    }
    VEHICLE_ACTION {
        uuid id PK
        uuid vehicle_id FK
        uuid created_by FK
        enum action_type "PRICE_REDUCTION_PLANNED | PROMOTION | TRANSFER_TO_BRANCH | SEND_TO_AUCTION | HOLD | OTHER"
        text note
        string idempotency_key "UK with created_by"
        enum source "MANUAL | SUGGESTED"
        string rule_id "suggestion that was followed"
        timestamptz created_at
    }
    MODEL_BENCHMARK {
        uuid dealership_id FK "null = group-wide"
        string make
        string model
        int median_days_to_sell
        int p75_days_to_sell
        int sample_size
        timestamptz computed_at
    }
    APP_USER {
        uuid id PK
        uuid dealership_id FK
        string email
        enum role "MANAGER | VIEWER"
    }
```

Design decisions:

- **Age is derived, not stored** (see A1). `AgingService` computes the dealership-local date `$today` and
  the cut-off `$agingCutoff = $today − AGING_THRESHOLD_DAYS`, and passes both as query parameters:
  `days_in_stock = $today − stocked_at`, aging ⇔ `stocked_at < $agingCutoff`. Not using the database's
  `current_date` avoids an off-by-one around midnight for dealerships in other timezones than the DB server,
  and makes the rule testable with a fixed clock. A vehicle becomes "aging" on day 91 with no cron job and no
  stale flags, and the age filter is a plain range predicate on `stocked_at`, which is index-friendly.
- **Vehicle identity = the DMS stock record**, not the VIN. The same VIN can legitimately appear more than
  once (sold and traded back, transferred between rooftops), so `vin` is indexed but not unique; the natural
  key is `(dealership_id, dms_stock_id)`. A re-stocked vehicle is a new stock record with a fresh `stocked_at`.
- **Actions are append-only and immutable.** Each action is a new row, giving a full audit trail ("who planned
  a price reduction and when"); a correction is a new entry, never an edit. `vehicles.latest_action_id` is
  updated in the same transaction, under a row lock, so the list view needs no lateral join per row and
  concurrent writes cannot leave it pointing at an older action.
- **Indexes:** `(dealership_id, status, stocked_at)` (list + aging filter + age sort),
  `(dealership_id, make, model)` (facets + filters), unique `(dealership_id, dms_stock_id)`,
  `(dealership_id, vin)` and `(dealership_id, stock_number)` (search), `(vehicle_id, created_at desc)` on
  actions, unique `(created_by, idempotency_key)` on actions.

### 3.2 API contract (REST, `/api/v1`)

| Method & path | Purpose |
| --- | --- |
| `GET /vehicles?make=&model=&minAgeDays=&maxAgeDays=&aging=true&status=&q=&sort=daysInStock:desc&page=1&pageSize=25` | Filtered, paginated inventory (R1, R2) |
| `GET /vehicles/facets` | Distinct makes / models (with counts) for filter dropdowns |
| `GET /inventory/summary` | KPIs: total, aging count, % aging, avg days in stock, age-bucket histogram, `dataAsOf` (last DMS sync) (R2) |
| `GET /insights/attention?limit=20` | Prioritised attention queue with reason chips and suggested action (§4, I3–I4) |
| `GET /insights/action-effectiveness` | Outcome per action type for this dealership (§4, I5) |
| `GET /vehicles/:id` | Vehicle detail incl. latest action, risk tier, holding cost and suggestion |
| `GET /vehicles/:id/actions` | Action history (R3) |
| `POST /vehicles/:id/actions` `{ actionType, note, source?, ruleId? }` + header `Idempotency-Key` | Log a status / proposed action (R3) → `201`; a retried request with the same key returns the original action instead of creating a duplicate |
| `GET /healthz`, `GET /readyz`, `GET /metrics` | Liveness, readiness (DB check), Prometheus metrics |

List response shape: `{ data: Vehicle[], page, pageSize, total }` where each `Vehicle` includes computed
`daysInStock`, `isAging`, `latestAction` and the insight fields `riskTier`, `holdingCost`, `priorityScore`,
`recommendation { actionType, ruleId, reasons[] }`. Errors use one envelope:
`{ error: { code, message, details?, requestId } }`.

---

## 4. Intelligence Layer — what makes the dashboard "intelligent"

A plain inventory list tells a manager *what* is in stock. The intelligence layer tells them **which vehicles
need attention, why, what to do next, and whether past actions worked**. It is a separate, explicit
component (`InsightsService`), not something spread across the UI.

Design principles:

- **Explainable:** every flag, score and suggestion shows its reasons ("104 days in stock · 2.1× this model's
  usual time to sell · no price change yet"). Managers will not act on a black box.
- **Advisory, never automatic:** the system suggests; the manager decides. It never changes prices or logs
  actions by itself.
- **Grounded in the dealership's own data:** benchmarks come from that dealership's (and the group's) actual
  sales history, not generic rules of thumb.
- **Incremental:** explainable rules and statistics in the MVP; machine learning and an LLM summary later,
  behind the same interface, once there is enough data to justify them.

### 4.1 Capabilities

| # | Capability | What the manager sees | How it works | Phase |
| --- | --- | --- | --- | --- |
| I1 | **Risk tiers & early warning** | Each vehicle tagged *Fresh / Watch / At risk / Aging / Critical*; vehicles flagged **before** they hit 90 days | Tiers by days in stock (0–30 / 31–60 / 61–90 / 91–120 / > 120). A vehicle is promoted to *At risk* early if it has already exceeded **1.5× the median days-to-sell** for the same make/model at this dealership (I1 uses the model benchmark, §4.3). | MVP |
| I2 | **Holding cost** | "≈ £1,240 spent holding this vehicle"; total holding cost of aging stock in the KPI header | `days_in_stock × daily holding cost`, where daily cost = list price × floor-plan interest rate / 365 + a daily overhead/depreciation figure, both configured per dealership | MVP |
| I3 | **Prioritised attention queue** | A "Needs attention" list, highest priority first, with reason chips: *Aging, no plan* · *Plan logged 21 days ago, still unsold* · *High holding cost* | Priority score (0–100) = weighted sum of: days beyond the threshold, holding cost, no action logged, action older than 14 days without a sale. Weights are config. | MVP |
| I4 | **Suggested next action** | On each at-risk/aging vehicle: "Suggested: **Price reduction** — 104 days in stock, 2.1× model's usual time to sell, no price change yet". One click pre-fills the "Log action" form; the manager can accept, edit or ignore. | Versioned, explainable rule set (§4.2) | MVP |
| I5 | **Action effectiveness** | "At this dealership, vehicles sold a median of **11 days** after a price reduction and **6 days** after being sent to auction" | For each logged action, track the outcome (sold? days from action to sale). Aggregated per action type per dealership; shows "not enough data yet" below 10 outcomes. | MVP |
| I6 | **Predicted days-to-sell** | "Likely to sell in ~45 days (± 10)" | Regression model (e.g. gradient boosting) trained on the group's sales history: make, model, year, mileage, price vs. benchmark, season, dealership | Phase 2 |
| I7 | **Weekly brief in plain language** | "This week: 14 aging vehicles (+3), 5 without a plan, £18k holding cost. Biggest concern: …" | LLM summarises the attention queue and KPIs from structured API data only; no customer data sent; can be switched off | Phase 2 |

### 4.2 Recommendation rules (MVP)

Rules are evaluated in order; the first match produces a suggestion with its reasons. Thresholds can be
overridden per dealership.

| Rule | Condition | Suggested action | Reason shown |
| --- | --- | --- | --- |
| RULE-1 | > 120 days **and** a price reduction was logged ≥ 14 days ago **and** still unsold | `SEND_TO_AUCTION` | "Already reduced N days ago; still unsold at D days" |
| RULE-2 | Aging **and** the same make/model sells ≥ 30 % faster at another dealership in the group | `TRANSFER_TO_BRANCH` | "Sells in X days at <branch> vs Y days here" |
| RULE-3 | Aging **and** no price reduction in the vehicle's history | `PRICE_REDUCTION_PLANNED` | "D days in stock; no price change yet" |
| RULE-4 | *At risk* (61–90 days, or > 1.5× model benchmark) **and** no action logged | `PROMOTION` | "Slower than usual for this model (X vs Y days)" |
| — | None of the above | no suggestion | — |

The rule set is code-reviewed configuration with a `rulesetVersion`. Every suggestion carries its `ruleId` and
version, and when a manager logs an action the system records whether it came from a suggestion
(`source = SUGGESTED | MANUAL`, `rule_id`). That creates a **feedback loop**:

1. **Acceptance rate per rule** (how often managers follow it) shows which rules are trusted.
2. **Outcome per rule** (I5) shows which rules actually lead to sales, so thresholds can be tuned from evidence.
3. The same labelled history (vehicle → action → outcome) becomes the **training data for I6** in Phase 2.

### 4.3 How it fits the architecture

- **`InsightsService`** — a pure domain module: `riskTier()`, `holdingCost()`, `priorityScore()`,
  `recommend()`. No I/O; inputs are the vehicle, its action history, the model benchmark and "today", so every
  rule is unit-tested with fixed data.
- **Benchmark job** (nightly, same scheduler as the importer) — fills `model_benchmarks`
  (`dealership_id`, `make`, `model`, `median_days_to_sell`, `p75_days_to_sell`, `sample_size`, `computed_at`)
  from vehicles sold in the last 12 months. If a dealership has fewer than 5 sales for a model it falls back to
  the group-level figure, and below that to no benchmark (tiers then use days in stock only).
- **Read path** — list, detail and attention endpoints enrich each vehicle with `riskTier`, `holdingCost`,
  `priorityScore` and `recommendation`. This is computed at read time from current data (benchmarks are a
  small lookup per make/model), so insights are never out of step with the vehicle's age.
- **Data it needs** — `vehicles.sold_at` (set by the importer), per-dealership cost settings, `model_benchmarks`,
  and `vehicle_actions.source` / `rule_id`.
- **Phase 2** — the ML model is trained offline and writes nightly scores to a `vehicle_predictions` table that
  `InsightsService` reads, so no online model serving is needed. The LLM brief is a backend call that receives
  the structured attention-queue JSON and returns text; its output is shown with the underlying figures.

**Why rules and statistics first, not ML:** they work from day one without training data, are explainable to
managers and to the client, are deterministic and testable, and the feedback loop above produces exactly the
labelled data an ML model needs later. ML is added only when it can be shown to beat the rules on that data.

---

## 5. Data Flow

### 5.1 Viewing and filtering inventory (R1 + R2)

```mermaid
sequenceDiagram
    autonumber
    actor M as Manager
    participant UI as React SPA
    participant Q as TanStack Query cache
    participant API as Fastify API
    participant S as Inventory/AgingService
    participant DB as PostgreSQL

    M->>UI: Open dashboard / change filter (make=Ford, aging=true)
    UI->>UI: Write filters to URL query string
    UI->>Q: useQuery(['vehicles', filters])
    alt cached & fresh
        Q-->>UI: cached page
    else miss / stale
        Q->>API: GET /api/v1/vehicles?make=Ford&aging=true&page=1
        API->>API: validate query (Zod) · verify JWT → dealershipId
        API->>S: listVehicles(dealershipId, filters)
        S->>S: today = clock.now() in dealership TZ · agingCutoff = today − 90
        S->>DB: SELECT …, $today − stocked_at AS days_in_stock<br/>WHERE dealership_id=$1 AND status IN (IN_STOCK,RESERVED)<br/>AND make=$2 AND stocked_at < $agingCutoff<br/>ORDER BY … LIMIT/OFFSET
        DB-->>S: rows + total
        S-->>API: DTOs (daysInStock, isAging, latestAction)
        API-->>Q: 200 JSON
        Q-->>UI: render table, aging badges
    end
    par in parallel
        UI->>API: GET /inventory/summary
        API-->>UI: KPI cards (aging count highlighted)
    end
    Note over Q: background refetch every 60 s + on window focus
```

### 5.2 Logging an action on an aging vehicle (R3)

```mermaid
sequenceDiagram
    autonumber
    actor M as Manager
    participant UI as React SPA
    participant API as Fastify API
    participant A as ActionService
    participant DB as PostgreSQL

    M->>UI: "Log action" → PRICE_REDUCTION_PLANNED, note
    UI->>UI: optimistic update of row's latest action
    UI->>API: POST /api/v1/vehicles/{id}/actions (Idempotency-Key: uuid)
    API->>API: verify JWT · role = MANAGER (else 403) · validate body
    API->>A: recordAction(dealershipId, userId, vehicleId, dto, key)
    A->>DB: BEGIN
    A->>DB: SELECT vehicle WHERE id=$1 AND dealership_id=$2 FOR UPDATE (404 if not owned)
    A->>DB: INSERT vehicle_actions … ON CONFLICT (created_by, idempotency_key) → return existing
    A->>DB: UPDATE vehicles SET latest_action_id = …
    A->>DB: COMMIT
    A-->>API: created action
    API-->>UI: 201 Created
    UI->>UI: invalidate ['vehicles'], ['vehicle', id], ['summary']
    Note over UI,API: on error → roll back optimistic update, show toast with requestId
```

### 5.3 Ingestion

`DMS export / seed CSV → Import job → validate rows → UPSERT vehicles ON CONFLICT (dealership_id,
dms_stock_id) → mark stock records missing from the feed as SOLD/REMOVED → set dealerships.last_synced_at →
emit metrics (rows imported, rejected, duration)`. Because aging is derived from `stocked_at`, ingestion
never has to recompute flags.

Safeguards, because a bad feed is the most likely way to corrupt the dashboard:

- **Per-dealership transaction:** a dealership's import either fully applies or not at all.
- **Invalid rows are rejected individually** (logged + counted), never silently coerced; the rest of the
  feed still applies.
- **Mass-removal guard:** "missing ⇒ sold" is only applied for a *complete* snapshot, and the import aborts
  (and alerts) if it would remove more than a configurable share of stock (default 20 %) — a truncated or
  empty file must not wipe a dealership's inventory.
- **Visible staleness:** if a sync fails, the dashboard keeps serving the last good data and shows
  "Data as of …" from `last_synced_at`, so managers never mistake stale data for current data.

### 5.4 Freshness strategy

Inventory changes on the order of minutes (sales, new arrivals, the import schedule), so **polling every
60 s with TanStack Query** gives "real-time enough" freshness with zero extra infrastructure. If sub-second
multi-user updates become a requirement, the upgrade path is a Server-Sent Events endpoint
(`GET /events`) that emits `vehicle.action_logged` / `inventory.updated` events, which the SPA translates into
query invalidations — the rest of the design is unchanged.

---

## 6. Technology Choices

| Layer | Choice | Justification |
| --- | --- | --- |
| Language (both tiers) | **TypeScript** | One language end-to-end; compile-time safety on the API contract; shared mental model for a small team. |
| Frontend build | **Vite + React 18** | Fast dev server/HMR, simple static output that any CDN/Nginx can host; React is the declared stack and has the richest ecosystem for data-heavy UIs. |
| UI kit | **Ant Design** | Enterprise-grade `Table` (sorting, pagination, column filters), `Form`, `Drawer`, `Statistic`, `Tag` out of the box — exactly the dashboard primitives needed, with accessible defaults and a theme token system. |
| Server state | **TanStack Query** | Caching, background refetch, optimistic updates and invalidation solved declaratively; avoids a hand-rolled global store for what is essentially server data. |
| Routing / URL state | **React Router** | Filter state in the query string → shareable, bookmarkable views. |
| Backend runtime | **Node.js 22 LTS** | Declared stack; excellent for I/O-bound JSON APIs; long-term support. |
| Web framework | **Fastify** | High throughput, first-class schema-based validation and serialisation, built-in **pino** logging, mature OpenTelemetry instrumentation, generates OpenAPI from route schemas. Lighter than NestJS for a three-service domain. |
| Validation / contract | **Zod** + `fastify-type-provider-zod` → **OpenAPI** → `openapi-typescript` | Schemas defined once, used for runtime validation, generated docs, and typed frontend client — no drift between FE and BE. |
| Database | **PostgreSQL 16** | Relational data with clear relationships, strong date arithmetic for aging, composite/partial indexes, transactions for the action + latest-action update, JSONB available if DMS payloads need storing. |
| ORM / migrations | **Prisma** | Type-safe queries, declarative schema, versioned migrations and seeding; raw SQL escape hatch for the aggregate query. |
| Testing | **Vitest** + **React Testing Library** (FE), **Vitest + Supertest/`fastify.inject`** with **Testcontainers** Postgres (BE), **Playwright** (E2E) | Same test runner across tiers; integration tests run against a real Postgres, not mocks, so the aging SQL is actually verified. |
| Packaging | **Docker** + **docker compose** | Reproducible local environment (app + DB + observability) with one command; same images promote to cloud. |
| CI | **GitHub Actions** | Lint → type-check → test → build images on every PR. |
| Observability | **OpenTelemetry**, **pino**, **prom-client**, **Prometheus / Grafana / Tempo / Loki** | Vendor-neutral instrumentation; the backend can be pointed at any OTLP-compatible SaaS (Datadog, Honeycomb, Grafana Cloud) without code changes. |

**Alternatives considered:** NestJS (more structure, but heavier than needed for this domain), GraphQL (flexible
querying is not needed — filters are a fixed, well-known set; REST is simpler to cache and observe), MongoDB
(the data is relational and aging needs date-range queries + joins), WebSockets (bidirectional channel not
needed; polling/SSE suffices).

---

## 7. Observability Strategy

Goal: for any slow or failed request, an engineer can go from an alert → dashboard → trace → the exact log
lines in under a few minutes, and the business can see whether aging stock is being acted on.

### 7.1 Logging

- **Structured JSON logs** via pino (Fastify's native logger), written to stdout and shipped by the collector
  to Loki.
- Every log line carries `requestId`, `traceId`, `spanId`, `dealershipId`, `userId` (pseudonymous ID, never
  email), `route`, `statusCode`, `durationMs`.
- `requestId` is accepted from / returned in the `X-Request-Id` header and included in every error response,
  so a support ticket screenshot is enough to find the logs.
- Levels: `info` for request completion and business events (`vehicle.action_logged`, `import.completed`),
  `warn` for validation failures and slow queries (> 200 ms), `error` for unhandled exceptions (with stack).
- Redaction rules for `authorization` headers and any PII fields; debug logging disabled in production.

### 7.2 Metrics (Prometheus, `GET /metrics`)

| Type | Metric | Purpose |
| --- | --- | --- |
| RED (per route) | `http_server_requests_total{route,method,status}`, `http_server_duration_seconds` (histogram) | Rate, errors, latency — basis for SLOs |
| Runtime | Node event-loop lag, heap, GC (default prom-client collectors) | Detect saturation / leaks |
| Database | `db_query_duration_seconds{operation}`, pool in-use / waiting | Spot slow queries and pool exhaustion |
| Ingestion | `import_rows_total{result=ok\|rejected}`, `import_last_success_timestamp` | Detect a stalled DMS feed (stale data) |
| **Business** | `inventory_vehicles{dealership,aging}` (gauge), `vehicle_actions_logged_total{action_type}`, `aging_vehicles_without_action{dealership}`, `recommendations_shown_total{rule}`, `recommendations_accepted_total{rule}` | Shows whether the product achieves its purpose: is aging stock growing, and are managers acting on it, and are the suggestions trusted (acceptance rate per rule)? Gauges are refreshed by a lightweight query once a minute, not on every scrape, so monitoring never loads the database. |

### 7.3 Distributed tracing

- **OpenTelemetry Node SDK** with auto-instrumentation for HTTP, Fastify, Prisma/pg → OTLP → Collector →
  Tempo/Jaeger.
- The SPA propagates W3C `traceparent` on API calls (OTel web fetch instrumentation), so a trace spans
  *browser click → API → SQL*.
- Custom spans around domain operations (`AgingService.summary`, `ActionService.recordAction`) with
  attributes such as `dealership.id`, `filter.count`, `result.count`.
- Sampling: 100 % locally; in production parent-based 10 % head sampling plus tail-sampling of all errors
  and slow (> 1 s) traces at the collector.

### 7.4 Frontend telemetry

- React error boundary + `window.onerror` report to `POST /api/v1/telemetry/client-errors` (or Sentry).
- **web-vitals** (LCP, INP, CLS) sent to the same endpoint and exported as histograms.

### 7.5 Health, SLOs and alerting

- `/healthz` (process up) for liveness; `/readyz` (DB reachable, migrations applied) for readiness.
- **SLOs:** 99.5 % of API requests succeed (non-5xx) over 30 days; p95 `GET /vehicles` < 300 ms.
- **Alerts (Grafana):** error-budget burn rate (fast + slow window), p95 latency breach for 10 min, DB pool
  waiting > 0 for 5 min, `import_last_success_timestamp` older than 1 h (data is going stale), readiness
  failing.
- **Dashboards:** *Service health* (RED + runtime + DB), *Ingestion*, *Business — aging stock* (aging count
  trend per dealership, actions logged, aging vehicles with no action).

---

## 8. Security & Cross-cutting Concerns (summary)

- **Tenant isolation** enforced server-side in the repository layer; covered by integration tests that try
  to read/write another dealership's vehicles.
- **Authorization:** `MANAGER` may log actions; `VIEWER` is read-only.
- **Input validation** on every route (Zod); parameterised queries only (Prisma); sort fields whitelisted.
- **Security headers** (`@fastify/helmet`), rate limiting on write endpoints, HTTPS everywhere in production.
- **Config** via environment variables (`DATABASE_URL`, `AGING_THRESHOLD_DAYS`, `OTEL_EXPORTER_OTLP_ENDPOINT`,
  `JWT_SECRET`), validated at startup; secrets never committed.

---

## 9. Key Decisions, Risks & Evolution

### 9.1 Key design decisions and trade-offs

| Decision | Chosen | Rejected alternative | Trade-off accepted |
| --- | --- | --- | --- |
| Aging flag | Derived at read time from `stocked_at` | Stored `is_aging` column updated by a nightly job | Small per-query computation, in exchange for a flag that can never be stale or out of sync |
| Intelligence approach | Explainable rules + dealership sales statistics, advisory only | ML model / auto-repricing from day one | Less "clever" at first; but trusted, testable, works without training data, and generates the labelled data ML needs later (§4.2) |
| Architecture style | Modular monolith (one API, separate domain services) | Microservices | Single deploy unit; service boundaries (`Inventory` / `Aging` / `Action`) are kept clean so a service can be extracted if it ever needs to scale independently |
| Vehicle data ownership | DMS is the source of truth; dashboard is read-only for vehicles | Dashboard as its own vehicle master | Depends on the DMS feed (mitigated by §5.3 safeguards); avoids two conflicting sources of truth |
| Action storage | Append-only history + denormalised latest pointer | Single mutable `status` column | Slightly more storage and a transactional double write; gives audit trail and reporting |
| Freshness | 60 s polling | WebSockets / SSE from day one | Up to 60 s delay for *other* managers' changes; zero extra infrastructure. SSE is a drop-in upgrade (§5.4) |
| Pagination | Offset/limit with total count | Keyset (cursor) pagination | Simple page numbers in the UI; fine for ≤ 10k rows per dealership. Switch to keyset if a dealership grows far beyond that |
| Summary KPIs | Computed live with an aggregate query | Pre-computed / materialised table | Slightly more DB work per request; always consistent with the list |

### 9.2 Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| DMS feed is late, partial or malformed | Wrong or missing stock shown to managers | Transactional per-dealership import, row-level validation, mass-removal guard, "Data as of" banner, `import_last_success_timestamp` alert (§5.3, §7.5) |
| Wrong aging count around midnight / across timezones | Vehicles shown as aging a day early or late | Dealership-local "today" passed as a parameter; boundary tests at day 90/91 with a fixed clock (§3.1) |
| Data leaking between dealerships | Serious trust / contractual issue | `dealershipId` taken only from the token, enforced in the repository layer, covered by cross-tenant integration tests (§8) |
| Duplicate or lost actions (double-click, retries, two managers at once) | Confusing history, wrong "current status" | `Idempotency-Key`, row lock on the vehicle, latest pointer updated in the same transaction (§5.2) |
| Suggestions are wrong or ignored | Managers lose trust in the "intelligent" features | Advisory only, reasons always shown, minimum sample sizes for benchmarks, acceptance and outcome tracked per rule and thresholds tuned from evidence (§4.2) |
| Aging threshold / action list don't match the client's process | Rework | Both are isolated (config value, enum) and listed for sign-off (A1, A8) |

### 9.3 Scaling path

The baseline (one PostgreSQL instance + 2 stateless API replicas) comfortably serves the volumes in A10.
Each step below is only taken when a metric in §7 shows it is needed, and none requires redesigning the core:

1. **Read load grows** → add a PostgreSQL read replica for list/summary queries; writes stay on the primary.
2. **Summary queries get expensive** → cache `/inventory/summary` per dealership for 60 s (in-process or
   Redis), invalidated on import and on action writes.
3. **Very large dealerships** → switch the list to keyset pagination on `(stocked_at, id)`.
4. **Many dealer groups / regions** → partition `vehicles` and `vehicle_actions` by `dealership_id`, or
   deploy per region.
5. **Live multi-user updates required** → SSE channel per dealership, fed by PostgreSQL `LISTEN/NOTIFY`
   (or a message broker once there are many API instances).

---

## 10. Use of GenAI in the Design Phase

GenAI (Claude Code, an agentic coding assistant running in the repository) was used as a **design partner and
drafting accelerator**, with every decision reviewed and owned by the engineer.

### 10.1 How it was used

1. **Project scaffolding & context.** The repository was set up with a `CLAUDE.md` + `.claude/PROJECT.md`
   (the three core requirements) and `.claude/.env` (declared stack: React/TypeScript frontend,
   Node.js/TypeScript backend). This gave the assistant a fixed, explicit context so its output was grounded in
   the actual brief rather than generic assumptions.
2. **Requirement decomposition.** The assistant was prompted to restate each requirement as testable
   behaviour and to surface ambiguities, e.g. *"Is 'age' measured from stock-in date or model year?"*,
   *"Should actions be overwritten or kept as history?"*, *"How real-time is 'real-time'?"*. These questions
   drove explicit decisions recorded above (age from `stocked_at`; append-only history; 60 s polling with an
   SSE upgrade path). Where the brief stayed silent, the agreed assumption is written down with its rationale and
   the question for client sign-off in §1.1 (A1–A11), rather than being left implicit in the design.
3. **Option generation & trade-off analysis.** For each major choice (Fastify vs NestJS vs Express, REST vs
   GraphQL, polling vs SSE vs WebSockets, storing vs deriving the aging flag) the assistant listed options with
   pros/cons; the final choice was made against this assignment's scale and the "simplicity" goal.
4. **Drafting artefacts.** The assistant produced first drafts of the Mermaid architecture, ER and sequence
   diagrams, the API table and the observability metric catalogue, which were then edited for accuracy and
   consistency.
5. **Review pass.** The assistant was asked to critique the draft as a reviewer would — looking for missing
   tenant isolation, index coverage for the filter patterns, stale-data risks and observability gaps. This
   added, for example, the `aging_vehicles_without_action` business metric and the stale-import alert.

### 10.2 Guardrails applied

- **Human in the loop for every decision:** AI output was treated as a proposal; nothing was accepted
  without being checked against the requirements.
- **Avoiding over-engineering:** suggestions such as Kafka/event streaming, microservices, or a caching tier
  (Redis) were deliberately rejected as unjustified for the data volume and team size; they are noted as
  future options only.
- **Verification over trust:** technical claims (e.g. index usage for the `stocked_at` range predicate,
  OpenTelemetry auto-instrumentation support for Fastify/Prisma) are to be verified in implementation by
  integration tests and by inspecting real traces/`EXPLAIN` plans, not taken on faith.
- **No sensitive data shared:** only the public assignment brief and the repository's own files were given
  to the assistant; no real customer or dealership data.

### 10.3 Planned use in later phases

The same repository-level agent setup (`ba` → `uiweb` → `reactjs` → `reviewer`) will be used during
implementation to generate scaffolding and tests, with AI-generated code going through lint, type-check, the
test suite and a human code review before merge.

---

## 11. Future Enhancements

- SSE push for multi-manager live updates (§5.4).
- Scheduled DMS sync with change-data-capture instead of batch export.
- Phase 2 intelligence: predicted days-to-sell (I6), LLM weekly brief (I7), and external market price data
  to compare each vehicle's price against the market.
- Per-dealership configurable aging thresholds and multiple tiers (e.g. 60 / 90 / 120 days).
- Group-level view across dealerships for regional managers.
