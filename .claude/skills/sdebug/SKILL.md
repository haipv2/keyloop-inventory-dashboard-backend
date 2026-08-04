---
name: sdebug
description: Analyzes an error, stack trace, or bug report to find the root cause before proposing a fix. Use when the user pastes an error, stack trace, exception, log excerpt, or describes broken behavior to investigate.
---

# /sdebug — Error analysis, stack-trace reading, root-cause finding

## Workflow

Given the error/bug report: a stack trace, error message, log excerpt, or a description of the broken
behavior and how to reproduce it

### Step 1 — Gather evidence

- Parse any stack trace/log for file paths, line numbers, and the exception/error type; read each referenced
  location.
- If no stack trace was given, ask only if genuinely under-specified (e.g. no repro steps and no error text at
  all); otherwise infer the likely entry point from the description (route, component, job name) and locate it
  via Grep/Explore.
- Check recent history around the suspect lines (`git log -p -- <file>`, `git blame`) for a recent change that
  correlates with when the bug appeared.

### Step 2 — Trace the execution path

Follow the call chain from the failure point backward: what calls this function, what state/inputs does it
receive, where could that state have gone wrong (upstream validation, async timing, null propagation,
config/environment difference).

### Step 3 — Form and verify the root-cause hypothesis

State the hypothesis explicitly, then confirm it by reading the specific code that proves it (a missing null
check, a race between two async calls, a type mismatch, an off-by-one, a misconfigured environment value).
Don't stop at the first plausible-looking cause — confirm it explains *all* the observed symptoms, not just
some.

### Step 4 — Propose a fix

Present the root cause and a minimal, targeted fix (not a rewrite). Before applying it:
- If the fix touches `$BACKEND_PATH` and `BACKEND_AGENT` is empty for that path, do not edit it — report the
  fix as a spec for a human, per the backend write-access gating in `CLAUDE.md`.
- Otherwise, apply the fix, then run the project's type-check/lint/test commands to confirm it resolves the
  issue without breaking anything else.

### Step 5 — Report

Root cause (with the evidence that proves it), the fix applied (or proposed, if gated), and how it was
verified.
