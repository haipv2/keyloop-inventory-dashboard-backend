---
name: stestgen
description: Generates unit, integration, or E2E tests for existing code, matching the project's actual testing framework and conventions rather than introducing a new one. Use when the user asks to add test coverage for a function, module, or flow.
---

# /stestgen — Generate unit, integration, and E2E tests

## Workflow

Given the target and test type: e.g. "unit tests for OrderService.calculateFx", "integration tests for the
payout webhook", "E2E for the order creation flow"

### Step 1 — Discover existing testing conventions

Before writing anything, find: the test runner/framework already in use (from the manifest's scripts and
existing test files), the naming/folder convention (`__tests__`, `*.spec.ts`, `*Test.java`...), how mocks/
fixtures/test doubles are typically built in this codebase, and how to invoke the relevant test script per
`CLAUDE.md`'s Commands section. Never introduce a second testing framework alongside an existing one.

### Step 2 — Identify what needs covering

Read the target code and enumerate: the happy path, each branch/conditional, boundary values, error/exception
paths, and — for anything touching orders/payouts/compliance per `.claude/PROJECT.md` — the specific failure
modes that matter most (rejected KYC, partial payout, rate-mismatch, retried/duplicate webhook).

### Step 3 — Write tests

Match the existing file's/module's conventions exactly (assertion style, setup/teardown pattern, fixture
reuse). Reuse existing test utilities and fixtures before creating new ones. Respect the backend write-access
gating in `CLAUDE.md`: if the target is under `$BACKEND_PATH` and `BACKEND_AGENT` is empty for that path, do
not create test files there — report the recommended test cases as a spec instead.

### Step 4 — Run and verify

Run the tests via the project's own script. New tests must pass; if writing them TDD-style ahead of a fix,
confirm they fail for the expected reason first, then note that a corresponding fix is still needed.

### Step 5 — Report

Files created/modified, what each test covers, and any gaps intentionally left uncovered (with why — e.g.
requires a live external integration that can't be exercised in this environment).
