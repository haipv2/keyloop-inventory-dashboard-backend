# /xinit — Extended project init (analyze → sync CLAUDE.md/.env → generate RUN.md)

Like the built-in `/init`, but for this repo's template-based CLAUDE.md setup: it also keeps `.claude/.env`
(frontend/backend paths + stacks) in sync with reality, reviews/updates the existing `CLAUDE.md` instead of
just writing a fresh one, and produces a `RUN.md` with the concrete, stack-specific commands to run the
project — so `CLAUDE.md` can stay generic (per its own instructions) while `RUN.md` holds the copy-pasteable
specifics.

Optional focus for this run: **$ARGUMENTS** (e.g. "only re-check the backend", "we just added a Go service").
If empty, do a full analysis.

## Workflow

### Step 0 — Run the skill generator (once)

Before any analysis, invoke the built-in `/run-skill-generator` command exactly once for this `/xinit` run (do
not re-invoke it later in the workflow, even if subsequent steps touch skills). This keeps this repo's skill
set current before `/xinit` reviews/generates anything else.

### Step 1 — Analyze the actual codebase

Do not trust `.claude/.env` or `CLAUDE.md` as ground truth yet — verify against the real repo:

1. List the top-level directories. Identify which ones are the frontend and backend (or note if this is a
   single-project repo, or has more than two significant code directories — flag that instead of forcing it
   into a frontend/backend split).
2. For each project directory, find its manifest (`package.json`, `composer.json`, `pyproject.toml`,
   `requirements.txt`, `go.mod`, `Gemfile`, `Cargo.toml`, `pom.xml`, `build.gradle`, etc.) and lockfile, to
   determine: language, framework, package manager, and the actual install/dev/build/lint/test/type-check
   scripts it exposes.
3. Note any cross-cutting conventions worth recording: import aliases, environment file patterns
   (`.env.*`, build schemes/variants), i18n setup, design-token/theme system, real-time/queue integrations,
   and any lint rules that look load-bearing (e.g. banning a debug API in production code).
4. For large or unfamiliar codebases, delegate this exploration to the `Explore` agent rather than reading
   everything yourself — ask it to report structure, manifests, and scripts per directory.

### Step 2 — Sync `.claude/.env`

Compare findings against the current `.claude/.env` (`FRONTEND_PATH`, `FRONTEND_STACK`, `BACKEND_PATH`,
`BACKEND_STACK`). Update any value that's stale, wrong, or was a placeholder and is now real. If the repo
layout doesn't fit the frontend/backend shape at all, say so explicitly rather than forcing values in — ask
the user how they'd like `.claude/.env` structured instead of guessing.

Then sync the agent selection (`FRONTEND_AGENT` / `BACKEND_AGENT`): list the agents available in
`.claude/agents/` and map each detected stack to the matching catalog agent (e.g. React Native → `reactnt`,
PHP/Laravel → `php`). If no agent in the catalog matches a detected stack (e.g. Flutter, Java, NodeJS
today), leave that value **empty** and tell the user explicitly — "no <stack> agent in the catalog yet; the
/xrun pipeline will fall back to the main assistant for that side" — instead of guessing a near-miss agent.

### Step 3 — Review and update `CLAUDE.md`

`CLAUDE.md` is a generic, stack-agnostic template (see its own header comments) — the goal here is accuracy
and drift-fixing, **not** re-inflating it with stack-specific command lists or exhaustive detail (that
belongs in `RUN.md`, Step 4). Concretely:

- Fix anything factually wrong given Step 1's findings (e.g. a repository-layout description that no longer
  matches, a linting rule that's been removed, a stale architecture note).
- Add a short pointer for any load-bearing convention discovered in Step 1 that isn't covered by the existing
  generic sections (`Commands`, `Path Aliases`, `Architecture`, `Linting`) — keep additions as generic
  guidance/pointers, not hardcoded specifics.
- If `CLAUDE.md` doesn't exist yet, create it using this repo's own `CLAUDE.md` as the template: a
  `## Project Overview` section that `@`-imports `.claude/PROJECT.md` (write `.claude/PROJECT.md` from the
  README/package description if it doesn't exist yet), a `## Project Configuration` section that `@`-imports
  `.claude/.env`, plus generic `Repository Layout`, `Commands`, `Path Aliases`, `Architecture`, and `Linting`
  sections matching the structure already established here.
- Do not remove or contradict the "this file works unchanged across projects" framing — that's intentional.

### Step 4 — Generate/refresh `RUN.md`

Write the concrete, verified commands from Step 1 (never invented ones) so a developer can run the project
without reading manifests themselves. Structure it by project, e.g.:

```markdown
# RUN.md

## Frontend — `$FRONTEND_PATH` ($FRONTEND_STACK)

\`\`\`bash
<install command>
<dev/run command>
<build command>
<lint command>
<test command>
<type-check command, if applicable>
\`\`\`

## Backend — `$BACKEND_PATH` ($BACKEND_STACK)

\`\`\`bash
...same shape...
\`\`\`
```

Include any required setup steps that precede running commands (e.g. copying `.env.example` to `.env`,
starting a database container) if Step 1 found them. Omit a section entirely if that side of the repo is a
placeholder/not yet implemented — say so instead of inventing commands.

### Step 5 — Report to the user

Summarize, concisely:
- What `.claude/.env` values changed (before → after), if any.
- What in `CLAUDE.md` was fixed or added, and why (tie each change to a concrete finding from Step 1).
- Confirmation that `RUN.md` was created/updated, with the list of commands it now documents per project.
- Anything you flagged instead of guessing (ambiguous layout, missing manifest, unclear stack).
