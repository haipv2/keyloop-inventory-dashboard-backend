---
name: sapi
description: Designs REST/GraphQL/gRPC API contracts (new endpoint/resource, or a review of an existing one) matching this project's existing conventions exactly. Use when the user asks to design, add, or review an API endpoint, resource, schema, or contract.
---

# /sapi — REST / GraphQL / gRPC API design

## Workflow

Given the API requirement: the task described by the user (a new endpoint/resource to design, or "review this
API")

### Step 1 — Discover existing conventions

Read the current API layer under `$BACKEND_PATH` (REST controllers/resources, GraphQL schema, or gRPC protos
— whichever this project uses) and how `$FRONTEND_PATH` consumes it. Note the existing: URL/naming pattern,
request/response envelope shape, error format and status-code conventions, pagination/filtering/sorting
pattern, versioning scheme, and auth/authz mechanism.

### Step 2 — Design the contract

Produce: paths/methods (or schema/proto fields), request/response DTOs, validation rules, status/error codes,
and auth requirements — matching Step 1's conventions exactly. For anything in the order/payout/settlement
domain (per `.claude/PROJECT.md`), explicitly address:
- **Idempotency** — how a retried/duplicate request is detected and handled (idempotency key, natural
  uniqueness constraint).
- **Auditability** — what gets logged/recorded for compliance/ops traceability.
- Pagination and rate limits if the resource can grow unbounded.

### Step 3 — Output as a spec by default

Produce the design as a structured spec (like the `ba`/`uimbx` agents' handoff format) — do not implement
unless the user explicitly asks to. If implementation is requested: respect the backend write-access gating in
`CLAUDE.md` — hand off to `BACKEND_AGENT` if set, otherwise build the frontend against a mock matching this
spec and do not write to `$BACKEND_PATH`.

### Step 4 — Report

The full contract spec, the conventions it was matched against (with file references), and the
idempotency/auditability handling for any money-movement-adjacent endpoint.
