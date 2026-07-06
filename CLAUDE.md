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
> - `BACKEND_PATH` / `BACKEND_STACK`
> - `FRONTEND_AGENT` / `BACKEND_AGENT` — which agent from the `.claude/agents/` catalog implements each
>   side (empty = not implemented, or no catalog agent for that stack yet)
>
> When reusing this template for a new project, only `.claude/.env` and `.claude/PROJECT.md` need to change.

## Repository Layout

This monorepo root contains two directories, as declared in `.claude/.env`:

- `$FRONTEND_PATH` — frontend (stack: `$FRONTEND_STACK`)
- `$BACKEND_PATH` — backend (stack: `$BACKEND_STACK`)

If a declared path doesn't exist, is empty, or its stack is marked as a placeholder, treat that side as
not-yet-implemented — don't assume structure or conventions for it.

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
