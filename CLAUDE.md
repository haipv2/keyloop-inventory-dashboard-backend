# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

@.claude/PROJECT.md

> The mission/domain description above lives in [PROJECT.md](.claude/PROJECT.md), kept separate from the rest
> of this file on purpose: when reusing this CLAUDE.md as a template for another project, swap out
> `.claude/PROJECT.md` only — everything else below stays as generic, stack-agnostic structure. It lives under
> `.claude/` (rather than the repo root) so it doesn't collide with a target project's own root-level files.

## Project Configuration

@.claude/.env

> Folder paths, tech stacks, and agent assignments are declared in [.env](.claude/.env) instead of being
> hardcoded here, so this file works unchanged across projects with different languages/stacks. It lives
> under `.claude/` to avoid colliding with a target project's own root `.env`. Read `.claude/.env` before
> doing any work to resolve:
>
> - `PROJECT_NAME`
> - `FRONTEND_PATH` / `FRONTEND_STACK`
> - `MOBILE_PATH` / `MOBILE_STACK` — optional; only set when the project ships a mobile app (see the
>   mobile-resolution rule under Repository Layout)
> - `BACKEND_PATH` / `BACKEND_STACK`
> - `FRONTEND_AGENT` / `BACKEND_AGENT` / `MOBILE_AGENT` — which agent from the `.claude/agents/` catalog
>   implements each side (empty = not implemented, or no catalog agent for that stack yet)
>
> When reusing this template for a new project, only `.claude/.env` and `.claude/PROJECT.md` need to change.

## Repository Layout

As declared in `.claude/.env`:

- `$FRONTEND_PATH` — frontend (stack: `$FRONTEND_STACK`). May be `.` when this repo's own root is the
  frontend, or a subfolder/sibling path when the frontend lives elsewhere relative to `.claude/`. The
  frontend may itself be a **web app or a mobile app** — the stack declares which.
- `$MOBILE_PATH` — optional mobile app (stack: `$MOBILE_STACK`), for projects that ship a mobile app
  alongside (or instead of) a web frontend. **Mobile-resolution rule** used by all mobile-facing agents
  (`reactnt`, `uimbx`, `mobiledeploy`): the mobile app is `$MOBILE_PATH` if set; otherwise any
  `$FRONTEND_PATH` entry whose declared stack is a mobile stack (react native, expo, flutter, native
  android/ios); otherwise the project has no mobile app — don't invent one.
- `$BACKEND_PATH` — backend (stack: `$BACKEND_STACK`). May be a sibling directory outside this repo (e.g.
  `../other-repo`) when the backend is a separate checkout. Read-only unless a dedicated `$BACKEND_AGENT` is
  declared and implemented for it (see below).

Any of these paths may be a **comma-separated list** of multiple directories (e.g. a microservices
monorepo with several independently-deployable services, or more than one frontend app). Treat each entry
independently — don't assume they share a manifest or build config just because they're listed together. A
directory can also appear in both lists at once (e.g. a service whose backend lives at its root and whose
frontend lives in a `webapp/` subfolder under it) — that's a combined backend+frontend project, not a
conflict.

If a declared path doesn't exist, is empty, or its stack is marked as a placeholder, treat that side as
not-yet-implemented — don't assume structure or conventions for it.

## Backend write access is gated by `$BACKEND_AGENT`

Whether `$BACKEND_PATH` may be written to depends on `.claude/.env`:

- **`BACKEND_AGENT` is empty** (no catalog agent for that stack yet) → **read-only, reference only.** Never
  create, edit, or delete any file under `$BACKEND_PATH`; only read it to discover real routes, models,
  DTOs/resources, and conventions.
  - If a requirement needs a new or changed API endpoint that doesn't exist yet, do not implement it. Instead,
    assume the endpoint is already built to spec, and build the frontend against **mock data / a mocked API
    client** (e.g. a local fixture, a mock service module, or a flag-gated stub in the existing API layer) so
    the UI is fully demonstrable without any backend change.
  - Still read the backend to ground the mock in reality — match real field names, response shapes, and
    conventions from neighboring endpoints/resources so the mock is a faithful stand-in and swapping in the
    real endpoint later is a drop-in change.
  - Do not run backend install/build/test/migration commands that write to the backend project's state.
  - Business/requirement analysis may still describe what the backend *would* need to do (for a human to
    build later) — that's documentation, not a code change, and is fine.
- **`BACKEND_AGENT` is set** (e.g. `php`, `odoo`, `java`) and `$BACKEND_PATH` is implemented → that agent owns
  the backend and implements real changes directly under `$BACKEND_PATH`, per its own agent definition in
  `.claude/agents/`. Other agents (frontend agents, `ba`, etc.) still treat the backend as read-only reference
  and hand off backend work to `$BACKEND_AGENT` instead of editing it themselves.

## Commands

Don't assume a package manager or script names — they vary by stack. For each of `$FRONTEND_PATH` and
`$BACKEND_PATH`:

1. Find the manifest at its root (`package.json`, `composer.json`, `pyproject.toml`, `go.mod`, `Gemfile`, etc.)
   and identify the package manager from its lockfile (`pnpm-lock.yaml`, `package-lock.json`, `composer.lock`,
   `poetry.lock`, ...).
2. Read the manifest's scripts/commands for install, dev-server, build, lint, test, and type-check equivalents.
3. Use those exact commands rather than guessing generic ones (e.g. don't run `npm` when the lockfile is
   `pnpm-lock.yaml`).

## Path Aliases

If a project defines import aliases (`tsconfig.json` `paths`, a babel/webpack alias config, or a
language-specific equivalent), locate that config first and reuse its existing aliases in new imports instead
of relative paths. Don't invent aliases that aren't already configured.

## Architecture

Before making non-trivial changes, get oriented in the relevant project (`$FRONTEND_PATH` or `$BACKEND_PATH`)
by identifying its existing conventions rather than assuming a specific framework's patterns:

- **State management** — find where global/shared state is defined (e.g. a store layer, ORM models, a
  context/provider tree) and follow its existing pattern for new state.
- **API layer** — find how requests are made and responses shaped (client wrapper, generated client, ORM,
  controller/resource layer) and match existing conventions for new endpoints/calls.
- **Navigation/routing** — identify the routing library/convention in use before adding new screens/routes.
- **Real-time/async features** (websockets, queues, push notifications, background jobs) — find the existing
  integration and its event/naming conventions before adding new ones.
- **Environments** — if the project has multiple environments (dev/staging/production), find how each is
  configured (env files, build schemes/variants, feature flags) before adding environment-specific code.
- **i18n** — if the project has translations, find the existing mechanism (e.g. a translation-key prop or
  helper function) and use it rather than hardcoding user-facing strings.
- **Theme/design tokens** — if the project has a design token system (colors, spacing, typography), locate and
  reuse it rather than hardcoding style values.

## Linting

Check the lint config for project-specific rules (e.g. rules banning certain debug APIs in production code)
and follow them.
