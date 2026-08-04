---
name: sdb
description: Database expert workflow — SQL query optimization, EXPLAIN plan reading, index design, and schema migrations grounded in the real schema. Use when the user reports a slow query, asks about indexing, or needs a database migration designed.
---

# /sdb — SQL optimization, EXPLAIN analysis, indexing, migrations

## Workflow

Given the task: a slow query, a schema/index question, or a migration to design

### Step 1 — Ground the task in the real schema

Read the actual entities/models, repository/DAO layer, and existing migration files under `$BACKEND_PATH` for
the affected table(s) — never propose an index or migration against a guessed schema.

### Step 2 — Get the query and its execution plan

- If the user supplied a query, use it; otherwise locate it in the ORM/repository code (watch for
  ORM-generated N+1 patterns, not just hand-written SQL).
- Get the plan: if a `postgres` MCP connection is configured (`DATABASE_URI` set), run `EXPLAIN (ANALYZE,
  BUFFERS)` through it directly. Otherwise ask the user to paste the `EXPLAIN` output rather than guessing at
  the planner's behavior.
- Read the plan for sequential scans on large tables, missing/unused indexes, bad row-estimate vs. actual
  mismatches, and expensive sort/hash operations.

### Step 3 — Propose the fix

Query rewrite, new index (with the exact column order and type — composite vs. partial vs. covering —
justified by the plan, not by convention alone), or schema change. For a migration, follow the project's
existing migration tool/convention (Flyway/Liquibase or hand-rolled SQL scripts) found in Step 1.

### Step 4 — Respect backend write access

Per the `CLAUDE.md` gating rule: if `BACKEND_AGENT` is set for `$BACKEND_PATH`, hand the actual migration file
off to that agent to implement. If it's empty, produce the migration/index SQL as a reviewed spec only — do
not create files under `$BACKEND_PATH` directly.

### Step 5 — Report

The bottleneck found (with the plan evidence), the proposed change, and the expected impact (e.g. "removes the
seq scan on `orders`, ~40x fewer rows examined per the estimate"). Flag anything touching ledger/order/payout
tables as needing careful review given the correctness requirements in `.claude/PROJECT.md`.
