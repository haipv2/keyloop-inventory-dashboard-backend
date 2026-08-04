# /cestimateupdate — Refresh an existing estimate after requirement changes

Given a requirements folder that already has an estimate from `/cestimate`, re-analyzes **only the
documents that changed** since the last run and merges the result into an updated estimate — instead of
re-running `ba`/`estimation` against every feature from scratch. Requires the cache file `/cestimate`'s
Step 4 writes (`./estimations/<slug>-estimation-<date>.json`); if none exists for this folder, this command
tells you to run `/cestimate` first instead.

## Workflow

Given the input folder path: **$ARGUMENTS**

Execute the following steps sequentially. Do not skip Step 0 or Step 2 — later steps depend on their output.

### Step 0 — Resolve config and find the previous estimate

1. Read `.claude/.env` and resolve `FRONTEND_AGENT`, `BACKEND_AGENT`, `FRONTEND_PATH`, `BACKEND_PATH`.
2. Treat `$ARGUMENTS` as the input folder path (required — if empty, stop and ask the user for a folder
   path). Verify the folder exists and is non-empty; if not, stop and say so.
3. Derive `<slug>` from the folder's basename (same rule `/cestimate` uses: lowercase, non-alphanumeric
   runs collapsed to `-`, trimmed).
4. Look under `./estimations/` for files matching `<slug>-estimation-*.json`. If none exist, **stop here**
   and tell the user: no previous estimate found for this folder — run `/cestimate <folder>` first, this
   command has nothing to diff against.
5. If more than one matches, pick the one with the most recent `<date>` in its filename (parse the
   `YYYY-MM-DD`, and among same-day reruns the highest `-N` suffix). This is the **baseline cache**.

### Step 1 — Load the baseline cache

Read the baseline cache JSON found in Step 0. From it, keep in memory: the previous `files` list (path +
sha256 + readable), the previous `features` list (name, sourceFiles, baAnalysis, estimationBlock), the
previous `crossCuttingFindings`/`coverageGaps`/`rollupTable`/`risksAndAssumptions` text, the previous
`totalRange`, and the previous `generatedDate` (needed for the "changes since" section later).

### Step 2 — Diff current documents against the baseline

1. `Glob` the input folder recursively (current state). For every file found, compute a content hash (e.g.
   `sha256sum <path>` via Bash) — same method `/cestimate` used.
2. Classify every file by comparing against the baseline's `files` list:
   - **Unchanged**: path exists in baseline with the same hash.
   - **Modified**: path exists in baseline but the hash differs.
   - **New**: path not present in the baseline at all.
   - **Removed**: path present in the baseline but no longer found on disk.
3. For files `Read` cannot parse (`.docx`/`.xlsx`/`.pptx`/other binary/anything that errors), record as
   unreadable exactly as `/cestimate` does — don't skip silently.
4. If the diff shows **zero modified, zero new, and zero removed files**, stop here and tell the user the
   input folder hasn't changed since the baseline (`<generatedDate>`) — there is nothing to update. Do not
   spawn any agents or write a new report for a no-op run.

### Step 3 — Determine which features are impacted

Using the baseline's `features` list (each with its `sourceFiles`):

1. A feature is **unchanged** if every file in its `sourceFiles` is classified "unchanged" in Step 2. Carry
   its `baAnalysis` and `estimationBlock` forward verbatim — do not touch it.
2. A feature is **needs re-analysis** if any file in its `sourceFiles` is "modified." Re-extract its
   requirement text from the current (modified) file content.
3. A feature is **removed** if every file in its `sourceFiles` is classified "removed." Drop it entirely.
   If a feature had multiple source files and only some were removed (not all), treat it as "needs
   re-analysis" instead (re-read its remaining source files) rather than dropping it.
4. For every file classified **new**, read its content and extract discrete requirement(s)/feature(s) from
   it — the same extraction judgment `/cestimate`'s Step 1 applies — and add these as **new features**. If
   a new file's content is clearly an addition to an existing feature (e.g. a supplementary doc for a
   feature already in the baseline) rather than a standalone one, treat it as "needs re-analysis" for that
   existing feature instead of creating a duplicate.
5. Apply the same grouping guideline `/cestimate` uses if the number of changed/new features is large
   (group closely related ones before fan-out) — this should rarely trigger here since updates are usually
   smaller than a full first pass.

### Step 4 — Analyze changed/new features (ba)

For each feature classified "needs re-analysis" or "new" in Step 3, spawn the `ba` agent with the exact
same prompt template `/cestimate`'s Step 2 uses:

> You are ba, the business analyst for $PROJECT_NAME.
>
> A new task/requirement has come in:
>
> ---
> [INSERT FEATURE NAME + ITS EXTRACTED DESCRIPTION/TEXT — FOR "NEEDS RE-ANALYSIS" FEATURES, USE THE UPDATED TEXT FROM THE MODIFIED FILE(S), NOT THE OLD CACHED TEXT]
> ---
>
> Read the actual current state of the backend (`$BACKEND_PATH/`) and frontend (`$FRONTEND_PATH/`) per your
> agent instructions — do not assume from CLAUDE.md alone. Produce a complete **Requirement Analysis**
> following your standard output format, including the Handoff notes for `uimbx` and the implementation
> agent(s) declared in `.claude/.env`.

Do **not** spawn `ba` for any feature classified "unchanged" — that is the entire point of this command.
Collect the full Requirement Analysis for each changed/new feature.

### Step 5 — Re-estimate (estimation, incremental mode)

Spawn the `estimation` agent once with this exact prompt:

> You are estimation, the effort estimator for $PROJECT_NAME, running in **incremental update mode**.
>
> The input document folder for this project is: `$ARGUMENTS`
>
> The previous estimate was generated on `[BASELINE generatedDate]` with this total project range:
> `[BASELINE totalRange: optimistic – likely – pessimistic]`.
>
> These features are **carried over — unchanged** since the previous estimate. Reproduce their blocks
> verbatim, do not recompute them:
>
> ---
> [INSERT EACH UNCHANGED FEATURE'S CACHED `estimationBlock` FROM STEP 1/3, CONCATENATED, LABELED BY FEATURE NAME]
> ---
>
> These features are **new or changed** and need a fresh estimate, based on the `ba` Requirement Analyses
> below:
>
> ---
> [INSERT ALL COLLECTED REQUIREMENT ANALYSES FROM STEP 4, CONCATENATED, EACH LABELED BY FEATURE NAME, AND MARKED "NEW" OR "RE-ESTIMATED (was: <old estimationBlock summary>)"]
> ---
>
> These features were **removed** — drop them entirely from the rollup and total, and note their removal:
>
> ---
> [INSERT REMOVED FEATURE NAMES FROM STEP 3, OR "none" IF NONE]
> ---
>
> Read only the **new/modified** documents yourself per your agent instructions (Glob + Read on the input
> folder, but focus your reading effort on the changed/new files listed above — the unchanged files'
> cross-cutting findings from the previous estimate below still apply unless the new/modified content
> contradicts them):
>
> ---
> [INSERT BASELINE'S crossCuttingFindings AND coverageGaps TEXT FROM STEP 1, FOR CONTEXT]
> ---
>
> Resolve `FRONTEND_AGENT`/`BACKEND_AGENT` from `.claude/.env` and produce a complete **Project Estimation**
> per your standard output format, including the incremental-mode "Changes since previous estimate" section
> (added / re-estimated with deltas / removed / total delta).

Collect the full Project Estimation (with the "Changes since previous estimate" section) from `estimation`'s
output.

### Step 6 — Render and save the updated HTML report + refreshed cache

Do this yourself (main assistant), same convention as `/cestimate`'s Step 4:

1. Derive `<date>` as today's date (`YYYY-MM-DD`).
2. Render `estimation`'s output into the same self-contained HTML shape `/cestimate` produces (title,
   Document Inventory, cross-cutting findings, coverage gaps, per-feature sections, rollup table, total
   project range callout, risks/assumptions), **plus** a new "Changes since previous estimate" section
   rendered prominently near the top (added/re-estimated/removed features and the total delta) so the
   reader sees what moved without reading the whole report again.
3. Write it to `./estimations/<slug>-estimation-<date>.html`. If a file at that exact path already exists
   (re-run same day), append `-2`, `-3`, etc. — never overwrite silently. Keep the previous run's HTML and
   JSON files in place (they're the audit trail of what the estimate looked like before this update).
4. Write the refreshed cache to `./estimations/<slug>-estimation-<date>.json`, same structure `/cestimate`
   Step 4 uses, rebuilt from: unchanged features carried forward verbatim, new/re-estimated features' fresh
   `baAnalysis`/`estimationBlock` from Steps 4–5, the current full `files` list with fresh hashes (Step 2),
   and the new `totalRange`. This becomes the baseline for the *next* `/cestimateupdate` run.

### Step 7 — Report to the user

Summarize concisely:
- File diff: how many files unchanged / modified / new / removed (name the modified/new/removed ones).
- Feature diff: how many features carried over unchanged (no `ba`/`estimation` re-run needed) vs.
  re-estimated vs. added vs. removed — this is the savings this command exists to deliver, say it plainly
  (e.g. "6 of 9 features carried over unchanged; only 3 needed re-analysis").
- The total project range delta: previous → new (Optimistic – Likely – Pessimistic).
- Top risks introduced or changed by this update, if any.
- The saved file paths (new HTML + new cache JSON).
