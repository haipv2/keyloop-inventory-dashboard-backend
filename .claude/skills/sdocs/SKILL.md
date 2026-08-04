---
name: sdocs
description: Generates README, ADR, API docs, or architecture docs grounded in what the code actually does — never invents endpoints, behavior, or decisions not backed by the repo. Use when the user asks to document a service, write an ADR, or generate API/architecture documentation.
---

# /sdocs — Generate README, ADR, API docs, or architecture docs

## Workflow

Given the doc request: e.g. "README for payout-service", "ADR for switching to event-driven settlement",
"API docs for the order endpoints", "architecture doc for channel-integrate-service"

### Step 1 — Classify the doc type

Determine which of the four this is; if genuinely ambiguous, ask rather than guessing:

- **README** — project overview, setup, and usage for a folder/service.
- **ADR** (Architecture Decision Record) — a single past or proposed decision.
- **API docs** — the actual request/response contract of real endpoints.
- **Architecture docs** — how a system/service fits together.

### Step 2 — Gather source-of-truth per type

- **README**: manifest file + scripts (per `CLAUDE.md` Commands section), entry points, existing env-file
  templates, how to run/build/test.
- **ADR**: the actual code diff/commits and any discussion context the user provides; follow the standard
  shape — Title, Status, Context, Decision, Consequences.
- **API docs**: read the real controllers/resources/routes under `$BACKEND_PATH` (never document a planned but
  unbuilt endpoint as if it exists) — paths, methods, request/response DTOs, status/error codes, auth
  requirements.
- **Architecture docs**: read state management, API layer, routing, and any real-time/async integration per
  `CLAUDE.md`'s Architecture section; for this monorepo's multiple backend services, trace how they actually
  call each other before describing the topology.

### Step 3 — Write the doc

Match any existing doc conventions/location in the repo (e.g. a `docs/` or `docs/adr/` folder) if present;
otherwise place it next to the code it documents. Use diagrams (mermaid) for architecture/flow docs where a
picture is clearer than prose.

### Step 4 — Report

File(s) created/updated and, for API/architecture docs, an explicit note of anything the user described that
isn't yet implemented in code — call that out as aspirational rather than silently documenting it as current
state.
