---
name: srefactor
description: Refactors code (extract, rename, simplify, de-duplicate, reorganize) while verifying observable behavior is unchanged via the existing test suite. Use when the user asks to refactor, clean up, or restructure code without changing behavior.
---

# /srefactor — Behavior-preserving refactor

## Workflow

Given the refactor target and goal: e.g. "extract the validation logic in OrderService into its own class",
"simplify this component's state handling"

### Step 1 — Establish the behavior baseline

- Read the target code fully, plus any existing tests that cover it.
- Run the project's existing test suite/script for that area and record the current pass/fail result as the
  baseline. If nothing covers this code, say so explicitly — behavior preservation can't be mechanically
  verified, only reasoned about; recommend `/stestgen` first if the user wants a safety net before refactoring.

### Step 2 — Check backend write access before touching gated code

If the target falls under `$BACKEND_PATH` and `BACKEND_AGENT` is empty for that path, do not edit it — per the
`CLAUDE.md` gating rule this is read-only. Report the intended refactor as a spec instead.

### Step 3 — Refactor incrementally

Make the smallest set of structural changes that achieve the stated goal, matching the project's existing
conventions (path aliases, state-management pattern, naming). Do not change: public signatures callers depend
on, side effects, error handling behavior, or output shape — unless the user explicitly asked for that as part
of the goal. Do not add new features, options, or abstractions beyond the refactor's scope.

### Step 4 — Verify no behavior change

Re-run the same test suite/script and the type-check/lint commands. The pass/fail set must match the Step 1
baseline exactly (same tests passing, same tests failing if any were already broken). If a previously-passing
test now fails, that's a regression — fix the refactor, not the test, unless the test was asserting on
implementation details that legitimately changed.

### Step 5 — Report

What was restructured (with file paths), confirmation that the baseline test/lint results are unchanged, and
anything found along the way that's out of scope for this refactor but worth a follow-up.
