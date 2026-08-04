---
name: scode-review
description: Reviews code for best practices, security, and performance against this project's actual conventions — independent of the /crun pipeline's reviewer agent handoff. Use when the user asks for a standalone code review of a diff, PR, file, or path.
---

# /scode-review — Best-practice, security, and performance code review

## Workflow

Given the scope: a path, a PR/commit reference, or empty

### Step 1 — Determine scope

- If a path/file/PR was named, use that.
- Otherwise default to the current working tree diff: `git diff` (unstaged), then `git diff --staged`, then
  `git diff HEAD~1` if both are empty (nothing pending, review the last commit).

### Step 2 — Identify stack and conventions per changed file

For each changed file, resolve whether it falls under `$FRONTEND_PATH` or `$BACKEND_PATH` (see `.claude/.env`)
and read the relevant `CLAUDE.md` Architecture guidance (state management, API layer, routing, i18n, theme
tokens) so review comments are calibrated to this project's actual conventions, not generic ones.

### Step 3 — Review each changed file against these categories

- **Correctness** — logic errors, off-by-one, null/undefined handling, race conditions, unhandled edge cases.
- **Security** — injection (SQL/command/XSS), auth/authz gaps, secrets in code, unsafe deserialization,
  insecure direct object references — pay special attention to code touching orders, payouts, KYC/verification
  (per `.claude/PROJECT.md`, these carry correctness/compliance weight beyond typical code).
- **Performance** — N+1 queries, unnecessary re-renders/re-fetches, unbounded loops/collections, missing
  indexes implied by new queries, blocking calls on hot paths.
- **Maintainability & best practices** — naming, dead code, duplicated logic, adherence to existing patterns
  discovered in Step 2, over-abstraction or under-abstraction.
- **Convention compliance** — matches the project's actual path aliases, lint rules, and architectural
  patterns rather than introducing a parallel convention.

### Step 4 — Report

Output findings grouped by severity (**Critical / Warning / Suggestion**), each with `file:line`, a one-line
description of the defect, and a concrete fix suggestion. This is review-only — it does not modify files. If
the user wants fixes applied, say so explicitly and ask before editing.
