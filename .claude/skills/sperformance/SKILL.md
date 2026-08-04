---
name: sperformance
description: Diagnoses performance bottlenecks — latency, memory, CPU — by reading the actual hot-path code rather than a generic checklist. Use when the user reports something is slow, memory keeps growing, or asks for a performance analysis.
---

# /sperformance — Bottleneck, memory, CPU, and latency analysis

## Workflow

Given the symptom: e.g. "the order list endpoint is slow", "memory grows under load", "the dashboard
re-renders constantly"

### Step 1 — Gather evidence

Use whatever the user has: profiler output, logs, metrics, timing numbers. If none is available, do a static
read of the suspected hot path instead of guessing — ask for a profile only if the code reading genuinely can't
narrow it down.

### Step 2 — Check the likely bottleneck categories against the real code

- **Backend**: N+1 queries / lazy-loading traps in the ORM, missing indexes (cross-reference with `/sdb` if
  found), synchronous blocking calls on request threads, unbounded result sets, thread/connection pool sizing,
  inefficient (de)serialization, chatty calls to other services (channel-integrate, payout, etc.).
- **Frontend**: unnecessary re-renders (missing memoization, unstable props/keys), oversized bundles, waterfall
  data fetching, unthrottled expensive computations on the render path.

Read the actual call chain (controller → service → repository, or component → hooks → API client) to pinpoint
the specific offending lines rather than describing the category in the abstract.

### Step 3 — Propose fixes ranked by impact vs. effort

State the expected improvement and the tradeoff for each (e.g. caching adds staleness risk, an index adds
write overhead). Implement only if asked; respect the backend write-access gating in `CLAUDE.md` for anything
under `$BACKEND_PATH`.

### Step 4 — Report

The bottleneck(s) found with evidence (profile numbers, plan output, or the specific code pattern), the fix
proposed/applied, and the expected impact.
