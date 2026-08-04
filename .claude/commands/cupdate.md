# /cupdate — Refresh agents/skills/settings from the full available Claude Code setup

Re-syncs this project's `.claude/` scaffold (agents, commands/skills, `settings.json`) against everything
currently available to Claude Code for this user — the project's own `.claude/` plus the account-level
`~/.claude/` — and merges in anything new. **The project's existing files and settings always win on
conflict**: this command only adds what's missing, it never overwrites or deletes something the project has
already customized.

Optional focus for this run: **$ARGUMENTS** (e.g. "only check settings.json", "just re-check agents"). If
empty, do a full pass over agents, commands/skills, settings, and staged `CLAUDE.md` updates.

## Workflow

### Step 1 — Merge staged `CLAUDE.md` updates from `CLAUDE-UPDATE.md`

This is the **only** supported way to bring a newer template `CLAUDE.md` into a project that already has
one. When upgrading a project that uses an older version of this scaffold, the user must **not** copy the
new `CLAUDE.md` over the project's existing `CLAUDE.md` — instead they paste the entire new `CLAUDE.md`
content into the "Staged updates" section of `.claude/CLAUDE-UPDATE.md` and run `/cupdate`. A staged
full-file copy is handled the same way as partial updates: section by section, with the project's existing
content always winning unless the user explicitly resolves a conflict otherwise. Never overwrite the
project's `CLAUDE.md` wholesale.

Check `.claude/CLAUDE-UPDATE.md`:

- **Doesn't exist, or exists but its "Staged updates" section is empty** (only the template/instructions,
  no actual staged content): skip this step entirely, move on to Step 2.
- **Exists and has staged content**: merge it into the project's root `CLAUDE.md`, section by section
  (matching on `##`/`###` headers):

  - A staged section whose header isn't in `CLAUDE.md` yet → append it as a new section.
  - A staged section whose header exists and the staged content is purely additive (new bullets/paragraphs
    that don't contradict existing text) → merge it in.
  - A staged section that would change or remove existing `CLAUDE.md` content → **conflict**. Do not decide
    unilaterally — use `AskUserQuestion` (or ask inline) so the user picks: keep the existing `CLAUDE.md`
    wording, take the staged wording, or merge manually. Surface each conflict with both versions shown side
    by side so the user can compare before choosing.
  - Once all conflicts (if any) are resolved and the merge is written to `CLAUDE.md`, clear
    `CLAUDE-UPDATE.md`'s "Staged updates" section back to empty (keep the template/instructions above it
    intact) — the merged content now lives in `CLAUDE.md`, so leaving a copy staged would just be stale
    duplication next run.

### Step 2 — Inventory the project's current `.claude/`

Read, without modifying anything yet:

- `.claude/agents/*.md` — the agent catalog this project currently has.
- `.claude/commands/*.md` — the slash commands/skills this project currently defines.
- `.claude/skills/` if present.
- `.claude/settings.json` and `.claude/settings.local.json`.
- `.claude/.env` — in particular `FRONTEND_STACK`, `BACKEND_STACK`, `FRONTEND_AGENT`, `BACKEND_AGENT`.

### Step 3 — Inventory what's available at the account level

- `~/.claude/agents/*.md` and `~/.claude/commands/*.md`, if either directory exists — these are
  user-global agents/commands that apply across every project, not just this one.
- `~/.claude/skills/*/`, if it exists.
- `~/.claude/settings.json`.
- Skills surfaced by the current session's built-in/plugin skill listing (shown in your system context) —
  these run regardless of any file copy, so note which ones already cover a capability instead of trying to
  vendor them into the project.

If `~/.claude` has none of `agents/`, `commands/`, or `skills/`, say so plainly and skip straight to Step 5
(there's nothing new to add from that side, only `settings.json` to consider).

### Step 4 — Diff and classify

Compare Step 2 vs Step 3 by filename:

- **Global-only** (exists in `~/.claude/{agents,commands,skills}` but not in the project's `.claude/`
  equivalent): candidate to **add** to the project.
- **Present in both, identical**: nothing to do.
- **Present in both, different content**: do **not** touch the project's version. Flag it in the final
  report as a manual-review item with a one-line description of what differs — the project's copy may have
  been deliberately customized for this codebase.
- **Project-only**: leave as-is; this is project-specific and not a candidate for removal.

Also check `.claude/.env`: if `FRONTEND_AGENT` or `BACKEND_AGENT` is currently **empty** and a newly-available
agent (from Step 4's global-only additions, or already in the project's own `.claude/agents/` catalog) now
matches `FRONTEND_STACK`/`BACKEND_STACK`, propose setting it in the report — do not set it yourself if the
match is ambiguous, and never overwrite a value that's already non-empty.

### Step 5 — Merge `settings.json`

Deep-merge `~/.claude/settings.json` into the project's `.claude/settings.json`:

- `permissions.allow` / `deny` / `ask` arrays: union the two lists, de-duplicated. Keep every entry the
  project already has; append only global entries the project doesn't already have (a global entry that's
  more specific/narrower than an existing project entry, or vice versa, is not a duplicate — add it).
- `hooks`: keyed by event + matcher. Never remove or replace a hook the project already defines. Append any
  global-only hook the project doesn't have wired for that event/matcher.
- Any other top-level key present in both: the project's value wins, unchanged. Present only globally: adopt
  it into the project's file.

Show the user the before/after diff of `.claude/settings.json` before writing it — this file drives
permissions and hook execution, so don't apply it silently.

### Step 6 — Apply additive file changes

For each **global-only** agent/command/skill identified in Step 4: copy it into the project's
`.claude/agents/`, `.claude/commands/`, or `.claude/skills/` respectively. Only ever **create** new files this
way — never overwrite an existing project file, even if you believe the global version is newer or better.

### Step 7 — Report to the user

Summarize, concisely:

- Whether `CLAUDE-UPDATE.md` had staged content, and if so what was merged into `CLAUDE.md`, how any
  conflicts were resolved, and confirmation it was cleared back to empty afterward.
- Agents/commands/skills added (with source: account-level `~/.claude` vs elsewhere), and why each matched.
- `settings.json` merge: the concrete before → after diff (new permissions/hooks added, if any).
- Any `FRONTEND_AGENT`/`BACKEND_AGENT` proposal from Step 4, left for the user to confirm.
- Manual-review items: files that exist in both places with different content, listing what differs so the
  user can decide whether to reconcile them by hand.
- Confirmation that nothing already present in the project was overwritten or removed.
