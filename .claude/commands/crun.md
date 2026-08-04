# /crun — BA → Design → Implement → Review pipeline

Orchestrates a multi-agent workflow: **ba** (analysis) → **designer** (`uiweb` for web frontends /
`uimbx` for mobile frontends — frontend tasks only) →
**implementation agent(s)** (resolved from `.claude/.env`) → **reviewer** (code review), with a mandatory
fix/re-review loop. A project hook counts every invocation of the primary implementer agent and will
**block this flow from finishing until it has run at least twice** (initial implementation + at least one
revision), so do not try to shortcut the loop.

## Workflow

Given the task: **$ARGUMENTS**

Execute the following steps sequentially. Do not skip Step 0 — without it the completion hook has nothing
to enforce and will misbehave.

### Step 0 — Resolve agents and arm the completion hook

1. Read `.claude/.env` and resolve `FRONTEND_AGENT` and `BACKEND_AGENT` (plus `FRONTEND_PATH`/`BACKEND_PATH`).
2. Classify the task: **frontend**, **backend**, or **full-stack** (touches both sides).
3. Pick the **primary implementer**: the frontend agent for frontend/full-stack tasks, otherwise the
   backend agent.
4. Pick the **designer agent** (frontend/full-stack tasks only) from `FRONTEND_STACK`/`FRONTEND_AGENT`:
   - Web stack (`reactjs`, Next.js, antd/MUI, plain web) → `uiweb`.
   - Mobile stack (`reactnt`, Flutter, native mobile) → `uimbx`.
   - Ambiguous/unknown → default to `uiweb` for browser-rendered UIs, `uimbx` otherwise.
5. If the needed side's agent is **empty/undeclared** in `.claude/.env` (no catalog agent for that stack yet), do
   **not** arm the hook — skip to the pipeline below and perform that side's implementation yourself (main
   assistant), still going through ba, design (if frontend UI is involved), and at least one full
   reviewer → fix → re-review round.
6. Otherwise, arm the hook with the primary implementer's name (cross-platform, run from the repo root):

```bash
node .claude/hooks/crun-init.js <primary-implementer-agent-name>
```

### Step 1 — Analyze (ba)

Spawn the `ba` agent with this exact prompt:

> You are ba, the business analyst for $PROJECT_NAME.
>
> A new task/requirement has come in:
>
> ---
> $ARGUMENTS
> ---
>
> Read the actual current state of the backend (`$BACKEND_PATH/`) and frontend (`$FRONTEND_PATH/`) per your
> agent instructions — do not assume from CLAUDE.md alone. Produce a complete **Requirement Analysis**
> following your standard output format, including the Handoff notes for the designer agent
> (`uiweb`/`uimbx`) and the implementation agent(s) declared in `.claude/.env`.

Collect the full Requirement Analysis from ba's output.

### Step 2 — Design (uiweb/uimbx) — frontend/full-stack tasks only

Skip this step entirely for backend-only tasks (no UI surface).

Spawn the **designer agent resolved in Step 0** (`uiweb` for web frontends, `uimbx` for mobile) with this
exact prompt (substitute the resolved agent name):

> You are [DESIGNER-AGENT], the senior UI/UX designer for $PROJECT_NAME.
>
> The `ba` agent produced the following Requirement Analysis for this task:
>
> ---
> [INSERT FULL REQUIREMENT ANALYSIS FROM STEP 1]
> ---
>
> Before designing, discover the project's actual design system (theme tokens, components, navigation,
> i18n) per your agent instructions.
>
> Then produce a complete **Design Brief** detailed enough for the frontend implementation agent to
> implement without asking follow-up questions. Do not write any code — only the design specification.

Collect the full Design Brief from the designer's output.

### Step 3 — Implement, round 1

**Backend first for full-stack tasks**: if the task needs backend work, spawn the backend agent
(`BACKEND_AGENT` from `.claude/.env`) with ba's Requirement Analysis and its backend handoff note, and instruct it
to follow its own agent workflow (read first, implement, run tests, report the exact file list and whether
the frontend needs matching changes).

Then spawn the **primary implementer** (frontend agent for frontend/full-stack, backend agent for
backend-only) with this prompt, adapted to the side being implemented:

> You are [AGENT-NAME], the senior engineer for $PROJECT_NAME.
>
> Implement the following, exactly:
>
> ---
> [INSERT DESIGN BRIEF FROM STEP 2 — or, for backend-only tasks, BA'S REQUIREMENT ANALYSIS + BACKEND HANDOFF NOTE]
> ---
>
> Implementation rules:
> 1. Read the files the brief/analysis references before writing anything.
> 2. Reuse existing components, API methods, models, and utilities wherever specified.
> 3. Create only what does not already exist.
> 4. Follow the project's conventions you discover per your agent instructions (i18n, routing/screen
>    registration, store/module registration).
> 5. Run the project's own type-check/lint/test commands after implementation; fix all errors before
>    finishing.
> 6. Report back explicitly: every file created/modified (with paths), what was reused, and anything left
>    for a human to wire up manually.

Collect the implementer's file-change report — you'll need the exact file list for the reviewer.

### Step 4 — Review loop (reviewer ⇄ implementer)

Repeat the following until the reviewer's verdict is **APPROVED**:

**4a. Review.** Spawn the `reviewer` agent with this exact prompt:

> You are reviewer, reviewing code just written by [IMPLEMENTER-AGENT-NAME] for $PROJECT_NAME
> (in `$FRONTEND_PATH/` and/or `$BACKEND_PATH/`).
>
> The implementer reports having changed these files for this task:
>
> ---
> [INSERT IMPLEMENTER'S FILE LIST + SUMMARY FROM THE MOST RECENT ROUND]
> ---
>
> Task/design context:
> ---
> [INSERT DESIGN BRIEF (or REQUIREMENT ANALYSIS for backend-only) FROM EARLIER STEPS, AND ANY PRIOR REVIEW
> FINDINGS ALREADY ADDRESSED]
> ---
>
> Read each changed file and review it against your checklist, calibrated to this project's stack and
> conventions per your agent instructions. Scope comments to what changed — do not re-litigate previously
> approved code. Output findings by severity and end with **APPROVED** or **CHANGES REQUESTED** exactly as
> your agent instructions specify.

**4b. Branch on verdict:**
- If **CHANGES REQUESTED**: spawn the implementer again with a prompt that includes the reviewer's exact
  findings and instructs it to address every Critical/Warning item, re-run the project's type-check/lint,
  then report back the updated file list. Go back to **4a** for another review pass.
- If **APPROVED**: check how many times the primary implementer has been invoked so far in this flow
  (Step 3 + however many rounds ran in Step 4). **If fewer than 2 total invocations, you must still get a
  second implementer pass before finishing** — the hook will block the flow's completion otherwise. In that
  case, ask the implementer to do a light second pass (e.g. re-verify type-check/lint clean, or ask reviewer
  to look for any Suggestion-level polish) so the minimum is satisfied honestly rather than gamed.
  Otherwise, exit the loop.

### Step 5 — Report to user

Summarize what each agent actually did, in order:
- **ba**: key findings/requirement restatement and the main logic decided.
- **designer** (`uiweb`/`uimbx`, if run): the design decisions (1–3 bullets).
- **implementer(s)**: files created/modified across *all* rounds, and what each round changed (round 1 =
  initial build, round 2+ = fixes from review).
- **reviewer**: what was flagged each round and the final verdict.
- Any manual steps remaining for the developer (env vars, registrations, asset additions, etc).
