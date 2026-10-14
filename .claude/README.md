# $PROJECT_NAME — Claude Code Template

A reusable, stack-agnostic Claude Code setup (agents, slash-command pipelines, skills, hooks). Drop it into
any project, then point it at that project's folders/stack through **two files only**: `.claude/.env` and
`.claude/PROJECT.md`.

> This README, `.env`, and `PROJECT.md` live under `.claude/` (not the repo root) so they never collide with
> a target project's own root-level `README.md` / `.env`.

**Pick your scenario:**

| Your project… | Go to |
| --- | --- |
| has **no** Claude setup yet (no `CLAUDE.md`, no `.claude/`) | [A. New project](#a-new-project--no-claude-setup-yet) |
| already uses an **older copy of this template** | [B1. Upgrade this template](#b1-project-already-uses-an-older-copy-of-this-template) |
| has its **own** `CLAUDE.md` / `.claude/` (not from this template) | [B2. Adopt into an existing setup](#b2-project-has-its-own-claude-setup-not-from-this-template) |
| is already set up, but stack/folders **changed** | [C. Re-analyze](#c-re-analyze-a-project-stack-or-layout-changed) |

---

## What's in the template

| Path | What it is | Copy? | Edit per project? |
| --- | --- | --- | --- |
| `CLAUDE.md` (repo root) | Generic instructions; `@`-imports `.claude/PROJECT.md` + `.claude/.env` | ✅ | ❌ keep generic |
| `.claude/.env` | Folder paths, stacks, which agent implements each side | ✅ | ✏️ **yes — always** |
| `.claude/PROJECT.md` | Mission/domain description every agent reads | ✅ | ✏️ **yes — always** |
| `.claude/agents/` | Agent catalog (`ba`, `reviewer`, `reactjs`, `java`, …) | ✅ | ❌ |
| `.claude/commands/` | Pipelines: `/cinit`, `/crun`, `/cestimate`, `/cproposal`, `/cupdate`, … | ✅ | ❌ |
| `.claude/skills/` | Standalone skills (`sapi`, `sdebug`, `stestgen`, …) | ✅ | ❌ |
| `.claude/hooks/` | Node hooks enforcing `/crun` completion + `notify.js` | ✅ | ❌ |
| `.claude/settings.json` | Wires the hooks + base permissions | ✅ | ❌ (merge if one exists) |
| `.claude/scripts/` | Helper scripts used by `/cinit` | ✅ | ❌ |
| `.claude/CLAUDE-UPDATE.md` | Staging area for merging a newer `CLAUDE.md` (used by `/cupdate`) | ✅ | ❌ |
| `.claude/sounds/` | Sounds for `notify.js` | optional | ❌ |
| `.mcp.json` (repo root) | MCP servers (filesystem, context7, …) | optional | ✏️ fix the hardcoded `filesystem` path |
| `.gitignore` entries | Ignores `.claude/settings.local.json`, `.claude/scripts/node_modules` | ✅ append | ❌ |
| `.claude/deploy_*`, `DEPLOY.md`, `LOCAL.md` | Personal deployment/local-run notes | ❌ skip | — |

Generated **by** the template in the target project (don't copy): `RUN.md` (from `/cinit`),
`./estimations/*` (from `/cestimate`), `./proposal-*` (from `/cproposal`), `.claude/settings.local.json`
(per machine).

---

## A. New project — no Claude setup yet

### 1. Copy

```bash
TEMPLATE=/path/to/00.claudes        # this repo
TARGET=/path/to/your-project        # root of the project (or monorepo)

cp -r "$TEMPLATE/.claude" "$TARGET/"
cp "$TEMPLATE/CLAUDE.md" "$TARGET/"
cp "$TEMPLATE/.mcp.json" "$TARGET/"                          # optional
cat "$TEMPLATE/.gitignore" >> "$TARGET/.gitignore"           # then de-dupe by hand

# drop personal notes that don't belong to the new project
rm -f "$TARGET"/.claude/deploy_* "$TARGET"/.claude/DEPLOY.md "$TARGET"/.claude/LOCAL.md
```

### 2. Edit (only these two files)

**`.claude/.env`** — paths are relative to the folder that holds `.claude/`:

```
PROJECT_NAME=<name>

FRONTEND_PATH=<path>              # "." = repo root; "web" = subfolder; "../web-repo" = sibling checkout
FRONTEND_STACK=<stack>            # e.g. reactjs (antd), react native (expo)

BACKEND_PATH=<path>               # comma-separated for several services: svc-a,svc-b
BACKEND_STACK=<stack>             # e.g. java 8, spring boot 2.3 (maven)

FRONTEND_AGENT=<agent>            # from the catalog below; empty = no agent / not implemented
BACKEND_AGENT=<agent>             # empty = backend is READ-ONLY (UI is built against mocks)
```

- Don't know the values yet? Leave placeholders — `/cinit` detects and fills them.
- A side that doesn't exist yet: leave it as a placeholder; agents won't invent structure for it.

**`.claude/PROJECT.md`** — 1–3 paragraphs: what the product does, main domains/features, and what matters
most for design decisions (e.g. correctness of money movement, compliance…).

Also: if you copied `.mcp.json`, fix the `filesystem` server path and set any `${ENV_VAR}` it references.

### 3. Initialize

Open Claude Code at `$TARGET` and run:

```
/cinit
```

It analyzes the real codebase → corrects `.claude/.env` (paths, stacks, agent choice) → fixes drift in
`CLAUDE.md` → writes `RUN.md` with the verified install/dev/build/lint/test commands.

**Check after `/cinit`:** review the `.env` before/after it reports, and that `RUN.md` commands match how
you actually run the project.

### 4. Work

```
/crun <feature / requirement description>
```

See [Daily commands](#daily-commands) for everything else.

---

## B1. Project already uses an older copy of this template

Goal: get new agents/commands/hooks **without** losing the project's customizations.

### 1. Copy only what's new — never overwrite

```bash
# copies files that don't exist in the target yet; existing files are left untouched
cp -rn "$TEMPLATE/.claude/agents"   "$TARGET/.claude/"
cp -rn "$TEMPLATE/.claude/commands" "$TARGET/.claude/"
cp -rn "$TEMPLATE/.claude/skills"   "$TARGET/.claude/"
cp -rn "$TEMPLATE/.claude/hooks"    "$TARGET/.claude/"
cp -rn "$TEMPLATE/.claude/scripts"  "$TARGET/.claude/"
cp -n  "$TEMPLATE/.claude/CLAUDE-UPDATE.md" "$TARGET/.claude/"
```

(Alternatively put new agents/commands in `~/.claude/` and let `/cupdate` pull them in — same additive
rule.)

**Never copy** `CLAUDE.md`, `.claude/.env`, or `.claude/PROJECT.md` over the project's own — those hold the
project's identity.

Files that exist in both but differ (e.g. an agent you improved in the template) are **not** updated by
`cp -n` or `/cupdate`. Diff them and copy manually only if the project's copy was never customized:

```bash
diff -rq "$TEMPLATE/.claude/agents" "$TARGET/.claude/agents"
```

### 2. Stage the new `CLAUDE.md`

Open `$TARGET/.claude/CLAUDE-UPDATE.md` and paste the **entire** new template `CLAUDE.md` under
`## Staged updates`.

### 3. Merge

```
/cupdate
```

It merges the staged `CLAUDE.md` section by section (new sections appended, additive changes merged,
contradictions asked to you as conflicts), clears the staging area, adds any missing
agents/commands/skills, and shows a diff before merging `settings.json` (new hooks/permissions).

### 4. Re-analyze (recommended)

```
/cinit
```

Picks up new catalog agents for `FRONTEND_AGENT` / `BACKEND_AGENT` and refreshes `RUN.md`.

---

## B2. Project has its own Claude setup (not from this template)

The project already has a `CLAUDE.md` and/or `.claude/` written by hand or by the built-in `/init`.

### 1. Copy the template parts without clobbering

```bash
cp -rn "$TEMPLATE/.claude/." "$TARGET/.claude/"     # adds missing files only
rm -f "$TARGET"/.claude/deploy_* "$TARGET"/.claude/DEPLOY.md "$TARGET"/.claude/LOCAL.md
```

- If `$TARGET/.claude/settings.json` already existed, `cp -n` kept it → the `/crun` hooks are **not** wired
  yet. Step 3 (`/cupdate`) won't add them either unless they're in `~/.claude/settings.json`, so merge the
  `hooks` block from `$TEMPLATE/.claude/settings.json` by hand (or ask Claude to merge it).
- If the project already has its own `.claude/agents/<name>.md` with the same name as a catalog agent, the
  project's version is kept — check it fits what `/crun` expects.

### 2. Edit `.claude/.env` and `.claude/PROJECT.md`

Same as [A.2](#2-edit-only-these-two-files). Lift the domain/mission text from the existing `CLAUDE.md`
into `PROJECT.md`.

### 3. Merge `CLAUDE.md`

Do **not** replace the existing `CLAUDE.md`. Paste the template `CLAUDE.md` into
`.claude/CLAUDE-UPDATE.md` → `## Staged updates`, then:

```
/cupdate
```

The project's existing rules win unless you choose otherwise on each conflict. Make sure the result keeps
the `@.claude/PROJECT.md` and `@.claude/.env` imports — the agents depend on them.

### 4. Initialize

```
/cinit
```

---

## C. Re-analyze a project (stack or layout changed)

Already set up, but you added a service, moved folders, switched framework, or a new catalog agent now fits:

```
/cinit                                     # full re-analysis
/cinit only re-check the backend           # optional focus
/cinit we just added a payout-service
```

`/cinit` re-verifies against the real repo (it doesn't trust the current `.env`), updates `.env` + `CLAUDE.md`
drift, and regenerates `RUN.md`. To pull in newly-available agents/commands/settings at the same time, run
`/cupdate` first.

| Situation | Run |
| --- | --- |
| Folders/stack changed | `/cinit` |
| New agents/commands/skills added to the template or `~/.claude/` | copy (B1.1) or `/cupdate`, then `/cinit` |
| Newer template `CLAUDE.md` | stage it in `CLAUDE-UPDATE.md` → `/cupdate` |
| `PROJECT.md` (mission) changed | just edit it — no command needed |

---

## Daily commands

> Run `/cinit` at least once before any of these — they rely on the architecture context it establishes.

**Delivery**

| Command | What it does |
| --- | --- |
| `/crun <requirement>` | **BA → Design → Implement → Review** using the agents in `.env`. Backend is read-only (mocked) when `BACKEND_AGENT` is empty. |
| `/cdevops <task>` | Local infra via `devops`: Docker, networking, persistent volumes, docker-compose. Nothing destructive without confirmation. |
| `/cdeliver <task>` | Mobile delivery via `mobile-devops`: signing-key audit, Google Play / App Store releases, mobile CI/CD. |

**Pre-sales**

| Command | What it does | Output |
| --- | --- | --- |
| `/cestimate <docs-folder>` | `ba` per feature → `estimation` (person-days, split by agent) | `./estimations/<slug>-estimation-<date>.html` + `.json` cache |
| `/cestimateupdate <docs-folder>` | Re-estimates only features whose source docs changed (content hash vs cache) | new dated HTML + cache, with "Changes since previous estimate" |
| `/cproposal <docs-folder>` | `ba` → `estimation` → `proposal`: client-facing bid. Never fabricates names/prices — uses `[PLACEHOLDER]` + "Before sending" checklist | `./proposal-<slug>-<date>.html` + `.json` |
| `/cproposalupdate <feedback>` | Rewrites only the sections your feedback concerns; never re-runs `ba`/`estimation` | new dated HTML + cache, revision history |

**Maintenance**

| Command | What it does |
| --- | --- |
| `/cinit [focus]` | Analyze codebase → sync `.env` / `CLAUDE.md` → write `RUN.md` |
| `/cupdate [focus]` | Merge staged `CLAUDE-UPDATE.md`; add missing agents/commands/skills/settings from `~/.claude/`. Only adds, never overwrites. |

---

## Agent catalog (`.claude/agents/`)

**Stack-agnostic** (used by every project):

| Agent | Role |
| --- | --- |
| `ba` | Business analysis: reads the codebase, produces Requirement Analysis + handoff specs |
| `uimbx` | Mobile UI/UX design briefs within the project's design system |
| `uiweb` | Web UI/UX design briefs (antd/MUI/…, responsive) |
| `reviewer` | Stack-detecting code review → APPROVED / CHANGES REQUESTED |
| `devops` | Docker, networking, persistent volumes, docker-compose |
| `mobile-devops` | Signing keys, Google Play / App Store releases, mobile CI/CD |
| `estimation` | Person-day estimates per feature, split by implementer agent |
| `proposal` | Persuasive, evidence-grounded bid proposals |

**Stack-specific** (choose via `FRONTEND_AGENT` / `BACKEND_AGENT`):

| Agent | Stack |
| --- | --- |
| `reactnt` | React Native (Expo or bare) |
| `reactjs` | React web (antd, MUI, Chakra, Next.js, Vite, CRA — JS/TS) |
| `php` | PHP / Laravel |
| `java` | Java / Spring Boot (Maven) |
| `odoo` | Odoo (addons, ORM, QWeb, OWL) |
| `c_c++` | C / C++ (native libs, services, embedded, bindings — CMake/Meson/Bazel/Make) |

No agent for your stack yet (Flutter, NodeJS, …)? Leave the `.env` value empty — `/crun` falls back to the
main assistant for that side.

## Standalone skills (`.claude/skills/`)

Usable any time, outside `/crun` (type `/<name>` or let Claude pick them by task):

`sapi` (API design) · `sarchitecture` (system/DDD design) · `saudit` (OWASP/secrets/auth audit) ·
`scode-review` · `sdb` (SQL/indexing/migrations) · `sdebug` (root cause) · `sdocs` (README/ADR/API docs) ·
`sperformance` · `srefactor` · `stestgen` (unit/integration/E2E tests)

---

## Notes

- **Order matters:** edit `.env` + `PROJECT.md` → `/cinit` → then `/crun`, `/cestimate`, `/cproposal`.
- **Backend write access** is gated by `BACKEND_AGENT`: empty = read-only reference, frontend built against
  mocks that mirror real backend shapes.
- **Hooks** (`.claude/hooks/`, Node, no dependencies): `/crun` completion enforcement (`crun-init.js`,
  `crun-subagent-stop.js`, `crun-stop.js`) is wired in `.claude/settings.json` per implementer agent. When
  you add a new stack agent, add a matching `SubagentStop` matcher there too.
- **Notifications** (`notify.js` + `.claude/sounds/`) are per machine — configure them in
  `.claude/settings.local.json` (gitignored).
