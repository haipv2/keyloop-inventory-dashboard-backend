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
  empty if that side isn't implemented, or if no catalog agent exists for the stack yet — the `/crun`
  pipeline then falls back to the main assistant for that side.

If one side isn't implemented yet, leave the placeholder as-is — don't invent structure/conventions for it.

Also update [PROJECT.md](PROJECT.md) so it describes the mission/domain of the current project — it's the
file every agent reads to understand what the product is for.

## 2. Run `/cinit` to analyze the project

Once `.env` is correct, run:

```
/cinit
```

This command analyzes the current codebase (frontend + backend per the paths declared in `.env`), syncs `CLAUDE.md`/`.env` if needed, and generates a `RUN.md` with instructions for running the project (install, dev server, build, lint, test...).

## 3. Run `/crun` to assign work to the AI

Once the project context is in place, use:

```
/crun <feature/requirement description>
```

The `/crun` pipeline goes through: **BA (business analysis) → Design (UI/UX, frontend tasks) → Implement
(code) → Review**, using the implementation agents declared in `.env` plus the stack-agnostic agents below.

## 4. Run `/cestimate` to estimate a project

Given a folder of requirement/spec documents, use:

```
/cestimate <path-to-requirements-folder>
```

This pipeline goes through: **ba (per extracted feature) → estimation (effort)**, then saves a
self-contained HTML report to `./estimations/<slug>-estimation-<date>.html` at the repo root. Best run
after `/cinit`, for the same reason `/crun` is — `ba`'s reuse-vs-net-new findings need real architecture
context to be meaningful.

If the requirements folder changes later (added/edited/removed docs), use `/cestimateupdate` instead of
re-running `/cestimate` from scratch:

```
/cestimateupdate <path-to-requirements-folder>
```

It reads the cache file `/cestimate` saved alongside the HTML report (`./estimations/<slug>-estimation-<date>.json`),
diffs the current documents against it by content hash, and only re-runs `ba`/`estimation` for the
features whose source document actually changed — unchanged features are carried over verbatim. It saves a
new dated HTML + cache pair (never overwrites the previous run) with a "Changes since previous estimate"
section showing what was added, re-estimated, or removed, and the resulting total delta.

## 5. Run `/cproposal` to draft a bid proposal

Given a folder of a prospective client's project documents (RFP/tender/brief), use:

```
/cproposal <path-to-project-documents-folder>
```

This pipeline goes through: **ba (solution fit per requirement) → estimation (effort/cost basis) →
proposal (persuasive bid writing)**, then saves a self-contained, client-facing HTML proposal directly at
the repo root (`./proposal-<slug>-<date>.html`, the same directory level as `.claude/`). The proposal
differentiates this team against other bidders on **price, use-case/solution fit, technical qualifications,
and delivery reliability** — grounded only in verifiable evidence (this codebase, `PROJECT.md`, the
estimation numbers). It never fabricates client names, testimonials, credentials, or prices that weren't
supplied — missing ones are inserted as `[PLACEHOLDER]` fields and listed under a "Before sending" checklist
in the report. Best run after `/cinit`, for the same reason `/cestimate` is.

If you get feedback on a generated proposal (a section needs to sound stronger, a rate/reference client
needs adding, a claim needs tightening), use `/cproposalupdate` instead of re-running `/cproposal` from
scratch:

```
/cproposalupdate <feedback describing what to change>
```

It reads the cache file `/cproposal` saved alongside the HTML (`./proposal-<slug>-<date>.json`), maps your
feedback to the specific section(s) it actually concerns (executive summary, understanding requirements,
proposed solution, why us, reliability, pricing & timeline, competitive advantage table, or next steps),
and asks `proposal` to rewrite only those — every other section is carried over character-for-character
unchanged, and `ba`/`estimation` are never re-run. It saves a new dated HTML + cache pair (never overwrites
the previous version) with the feedback and changed sections appended to the cache's `revisions` history.

## Agent catalog (`.claude/agents/`)

**Stack-agnostic** (apply to every project):

| Agent | Role |
|---|---|
| `ba` | Business analysis: reads the existing codebase, produces a Requirement Analysis + handoff specs |
| `uimbx` | Mobile UI/UX design: discovers the project's design system, produces implementation-ready design briefs |
| `reviewer` | Code review: detects the changed files' stack, reviews for correctness/security/conventions |
| `devops` | Local infra: Docker, networking, persistent volumes, docker-compose |
| `estimation` | Effort estimation: turns ba's findings + raw docs into person-day estimates split by implementer agent |
| `proposal` | Bid proposal writing: turns ba's findings + estimation's numbers into a persuasive, client-facing bid document |

**Stack-specific** (pick per project via `FRONTEND_AGENT` / `BACKEND_AGENT` in `.env`):

| Agent | Stack |
|---|---|
| `reactnt` | React Native (Expo or bare) |
| `php` | PHP / Laravel |

More stack agents (Flutter, NodeJS, Java, ...) will be added to the catalog over time. When a project's
stack has no agent yet, leave the `.env` value empty — `/crun` falls back to the main assistant for that
side.

## Standalone skills (`.claude/skills/`)

Independent of the `/crun` pipeline, these can be invoked any time (by typing `/sname`, or automatically when
the task matches their description):

| Skill | Purpose |
|---|---|
| `sapi` | REST/GraphQL/gRPC API design |
| `sarchitecture` | System/microservices/event-driven/DDD design |
| `saudit` | OWASP Top 10, secrets, auth, injection audit |
| `scode-review` | Best-practice, security, performance code review |
| `sdb` | SQL optimization, EXPLAIN analysis, indexing, migrations |
| `sdebug` | Error analysis, stack-trace reading, root-cause finding |
| `sdocs` | README, ADR, API docs, architecture docs |
| `sperformance` | Bottleneck, memory, CPU, latency analysis |
| `srefactor` | Behavior-preserving refactor |
| `stestgen` | Unit/integration/E2E test generation |

## Maintenance: `/cupdate`

Once a project is up and running, `/cupdate` re-syncs its `.claude/` scaffold (agents, commands/skills,
`settings.json`) against anything new available at the account level (`~/.claude/`) — e.g. new agents or
permissions you've added globally since this project's `.claude/` was set up. It only ever adds what's
missing; it never overwrites or removes anything the project already has. Run it any time you want the
project to pick up account-level additions without re-running the full `/cinit` onboarding.

## Notes

- Don't run `/crun` before `/cinit` has completed — the pipeline needs the architecture/convention context that step analyzes.
- If you change the stack or folder structure, go back to step 1 (update `.env`) and re-run `/cinit`.
- Cross-platform hook scripts live in `.claude/hooks/` (Node, no dependencies): the `/crun` completion
  enforcement (`crun-init.js`, `crun-subagent-stop.js`, `crun-stop.js`) is wired in
  `.claude/settings.json`; sound/desktop notifications (`notify.js` + `.claude/sounds/`) are a per-machine
  concern configured in `.claude/settings.local.json`, which is gitignored.
