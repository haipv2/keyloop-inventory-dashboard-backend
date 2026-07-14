# $PROJECT_NAME — Claude Code Template

This repo is a generic Claude Code configuration template, reusable across projects with different stacks.
Follow the 3 steps below, in order, before assigning work to the AI.

> This README, `.env`, and `PROJECT.md` live under `.claude/` (instead of the repo root) so they don't
> collide with a target project's own root-level `README.md`/`.env` when this template is dropped into it.

## 1. Configure the `.env` file

Open [.env](.env) and declare the correct layout, tech stack, and agents for the project:

```
FRONTEND_PATH=<path-to-frontend-folder>
FRONTEND_STACK=<frontend-stack>

BACKEND_PATH=<path-to-backend-folder>
BACKEND_STACK=<backend-stack>

FRONTEND_AGENT=<catalog-agent-for-the-frontend-stack>
BACKEND_AGENT=<catalog-agent-for-the-backend-stack>
```

- `FRONTEND_PATH` / `BACKEND_PATH`: relative path (from this repo's root, where `.claude/` lives) to the
  frontend/backend project. Use `.` if this repo's own root is that side, a subfolder if it's nested inside,
  or a `../sibling` path if it's a separate checkout outside this repo.
- `FRONTEND_STACK` / `BACKEND_STACK`: description of the stack in use (framework, ORM, main libraries...).
- `FRONTEND_AGENT` / `BACKEND_AGENT`: which agent from the catalog (see below) implements each side. Leave
  empty if that side isn't implemented, or if no catalog agent exists for the stack yet — the `/xrun`
  pipeline then falls back to the main assistant for that side.

If one side isn't implemented yet, leave the placeholder as-is — don't invent structure/conventions for it.

Also update [PROJECT.md](PROJECT.md) so it describes the mission/domain of the current project — it's the
file every agent reads to understand what the product is for.

## 2. Run `/xinit` to analyze the project

Once `.env` is correct, run:

```
/xinit
```

This command analyzes the current codebase (frontend + backend per the paths declared in `.env`), syncs `CLAUDE.md`/`.env` if needed, and generates a `RUN.md` with instructions for running the project (install, dev server, build, lint, test...).

## 3. Run `/xrun` to assign work to the AI

Once the project context is in place, use:

```
/xrun <feature/requirement description>
```

The `/xrun` pipeline goes through: **BA (business analysis) → Design (UI/UX, frontend tasks) → Implement
(code) → Review**, using the implementation agents declared in `.env` plus the stack-agnostic agents below.

## Agent catalog (`.claude/agents/`)

**Stack-agnostic** (apply to every project):

| Agent | Role |
|---|---|
| `ba` | Business analysis: reads the existing codebase, produces a Requirement Analysis + handoff specs |
| `uimbx` | Mobile UI/UX design: discovers the project's design system, produces implementation-ready design briefs |
| `reviewer` | Code review: detects the changed files' stack, reviews for correctness/security/conventions |
| `devops` | Local infra: Docker, networking, persistent volumes, docker-compose |

**Stack-specific** (pick per project via `FRONTEND_AGENT` / `BACKEND_AGENT` in `.env`):

| Agent | Stack |
|---|---|
| `reactnt` | React Native (Expo or bare) |
| `php` | PHP / Laravel |

More stack agents (Flutter, NodeJS, Java, ...) will be added to the catalog over time. When a project's
stack has no agent yet, leave the `.env` value empty — `/xrun` falls back to the main assistant for that
side.

## Notes

- Don't run `/xrun` before `/xinit` has completed — the pipeline needs the architecture/convention context that step analyzes.
- If you change the stack or folder structure, go back to step 1 (update `.env`) and re-run `/xinit`.
- Cross-platform hook scripts live in `.claude/hooks/` (Node, no dependencies): the `/xrun` completion
  enforcement (`xrun-init.js`, `xrun-subagent-stop.js`, `xrun-stop.js`) is wired in
  `.claude/settings.json`; sound/desktop notifications (`notify.js` + `.claude/sounds/`) are a per-machine
  concern configured in `.claude/settings.local.json`, which is gitignored.
