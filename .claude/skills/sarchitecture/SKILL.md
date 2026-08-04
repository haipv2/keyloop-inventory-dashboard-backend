---
name: sarchitecture
description: Designs system/service architecture — microservices boundaries, event-driven flows, DDD bounded contexts — grounded in how this monorepo's services actually integrate today. Use when the user asks about system design, service boundaries, sync vs. async communication, or architecture tradeoffs.
---

# /sarchitecture — System, microservices, event-driven, and DDD design

## Workflow

Given the design request: the task described by the user (e.g. "how should settlement retries work across
payout-service and channel-integrate-service", "should this new feature be its own service or live in
ops-web")

### Step 1 — Map the current architecture

`$BACKEND_PATH` in this project is a list of services (`ops-web`, `customer-web`,
`channel-integrate-service`, `ops-web-schedule`, `payout-service`, `report-service`, `verification-service`,
`bp-domain`) — read each relevant one's actual integration points (REST calls, message queues/topics, shared
domain code in `bp-domain`) before proposing anything new. Don't assume a topology; find it.

### Step 2 — Apply DDD / event-driven / microservices principles deliberately

- **Bounded contexts** — does the new capability belong inside an existing service's context or does it need
  its own boundary? Justify against the existing decomposition, don't default to "new microservice."
- **Sync vs. async** — for cross-service calls, weigh request/response vs. event-driven, considering the
  existing pattern (e.g. if Ripple xCurrent / channel integration already uses an async model, match it).
- **Consistency & failure modes** — for anything touching orders/ledger/payouts (per `.claude/PROJECT.md`),
  address eventual consistency explicitly: what happens on partial failure, is a saga/compensation step
  needed, how is idempotency guaranteed on retry/redelivery.
- **Data ownership** — which service owns the authoritative record; how do others get a read-only view
  (replication, query, event projection) without violating that ownership.

### Step 3 — Produce the spec

Structured design doc: component/service list, data flow (mermaid diagram), chosen pattern per decision point
with the tradeoff, and the failure-mode handling from Step 2. This is a design spec only — no code. If the
user wants it persisted, suggest `/sdocs` to write it up as an ADR or architecture doc.

### Step 4 — Report

The proposed architecture, the key tradeoffs made and why, and any open question that needs a human/product
decision (e.g. compliance sign-off, a cost tradeoff) rather than a technical one.
