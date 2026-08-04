# /cestimate — Effort estimation pipeline (docs → ba → estimation → HTML report)

Orchestrates a 2-stage analysis pipeline over a folder of requirement/spec documents: **ba** (per extracted
feature, current-state/gap analysis — exactly as `/crun`'s Step 1 already does) → **estimation** (person-day
effort estimate across all features, split by implementer agent), then renders the result into a
self-contained HTML report saved under `./estimations/` at the repo root.

## Workflow

Given the input folder path: **$ARGUMENTS**

Execute the following steps sequentially. Do not skip Step 0 or Step 1 — later steps depend on their output.

### Step 0 — Resolve agents and validate the input folder

1. Read `.claude/.env` and resolve `FRONTEND_AGENT`, `BACKEND_AGENT`, `FRONTEND_PATH`, `BACKEND_PATH`.
2. Treat `$ARGUMENTS` as the input folder path (required — if empty, stop and ask the user for a folder path
   before doing anything else).
3. Verify the folder exists and is non-empty (e.g. `ls`/Glob check). If it does not exist, or exists but
   contains zero files, stop here and tell the user exactly that — do not fabricate a feature list or an
   estimate from nothing.

### Step 1 — Discover documents and extract discrete requirements/features

Do this synthesis yourself (main assistant), before any fan-out — this is the shared input every `ba` call
in Step 2 and the `estimation` call in Step 3 will be scoped against:

1. `Glob` the input folder recursively; `Read` every file found. For any file `Read` cannot handle
   (`.docx`, `.xlsx`, `.pptx`, other binary formats, or anything that errors), record it as **unreadable**
   with its path — do not skip it silently, and do not guess its contents.
   For every file (readable or not), also compute a content hash (e.g. `sha256sum <path>` via Bash) — this
   gets persisted in Step 4's cache file so a later `/cestimateupdate` run can tell exactly which files
   changed without re-reading everything.
2. If zero files were readable (even though the folder was non-empty), stop and report the full list of
   unreadable files to the user, asking them to convert at least one to `.md`/`.txt`/`.pdf` before retrying
   — do not proceed to Step 2 with no evidence.
3. From the readable documents, extract a list of **discrete requirements/features** — the same granularity
   `ba` normally analyzes one at a time in `/crun`. Ground this list only in what the documents actually say;
   never invent a feature not traceable to the text.
4. If the extracted list is large, group closely related requirements into a single combined feature entry
   before Step 2, rather than spawning one `ba` call per atomic bullet point (e.g. if the list exceeds ~12
   discrete items, group by module/epic — all requirements under one screen or one API resource collapse
   into one `ba` call). Judge "closely related" from the actual document content, not a hard rule.
5. Present nothing to the user yet — carry this feature list into Step 2 internally.

### Step 2 — Analyze each feature (ba)

For each feature/feature-group from Step 1, spawn the `ba` agent with this exact prompt (same template
`/crun`'s Step 1 uses):

> You are ba, the business analyst for $PROJECT_NAME.
>
> A new task/requirement has come in:
>
> ---
> [INSERT FEATURE NAME + ITS EXTRACTED DESCRIPTION/TEXT FROM STEP 1]
> ---
>
> Read the actual current state of the backend (`$BACKEND_PATH/`) and frontend (`$FRONTEND_PATH/`) per your
> agent instructions — do not assume from CLAUDE.md alone. Produce a complete **Requirement Analysis**
> following your standard output format, including the Handoff notes for `uimbx` and the implementation
> agent(s) declared in `.claude/.env`.

Collect the full Requirement Analysis from each `ba` call. Run these sequentially or in parallel batches per
the grouping decided in Step 1 — either way, collect every Requirement Analysis before Step 3.

### Step 3 — Estimate effort (estimation)

Spawn the `estimation` agent once with this exact prompt:

> You are estimation, the effort estimator for $PROJECT_NAME.
>
> The input document folder for this project is: `$ARGUMENTS`
>
> The `ba` agent has already produced the following Requirement Analyses, one per extracted feature:
>
> ---
> [INSERT ALL COLLECTED REQUIREMENT ANALYSES FROM STEP 2, CONCATENATED, EACH CLEARLY LABELED BY FEATURE NAME]
> ---
>
> Read every document in the input folder yourself per your agent instructions (Glob + Read), flagging any
> file you cannot parse. Use the raw documents specifically to catch cross-cutting requirements (compliance,
> security, performance, NFRs) that don't fit neatly into any single feature's ba analysis above. Resolve
> `FRONTEND_AGENT`/`BACKEND_AGENT` from `.claude/.env` and produce a complete **Project Estimation** following
> your standard output format — per-feature person-day ranges split by implementer, a rollup table, a total
> project range, and top risks/assumptions.
>
> If no ba Requirement Analyses were supplied at all, or every one of them is scoped to only one implementer
> side, do not force numbers onto the other side — estimate honestly from what's actually there.

Collect the full Project Estimation text from `estimation`'s output.

### Step 4 — Render and save the HTML report

Do this yourself (main assistant) — do not spawn another agent for this, same convention as `/cinit`'s
Step 4 writing `RUN.md` directly:

1. Derive a `<slug>` from the input folder's basename (lowercase, non-alphanumeric runs collapsed to a
   single `-`, trimmed of leading/trailing `-`).
2. Derive `<date>` as today's date in `YYYY-MM-DD` form.
3. Ensure the `./estimations/` folder exists at the repo root (sibling to `.claude/`, outside it) — create
   it if missing.
4. Render the `estimation` agent's Project Estimation output into a **self-contained HTML file**: plain
   semantic HTML5 (`<h1>`/`<h2>`/`<h3>`, `<table>`, `<ul>`/`<ol>`, `<p>`) with a single inline `<style>`
   block for readability (headings, table borders/zebra striping, a highlighted callout for the total
   project range and for risk items) — no external stylesheet, no CDN script, no JavaScript. Include:
   - A title header with the project/folder name and generation date.
   - The Document Inventory (readable vs. unreadable files) as a table.
   - Cross-cutting findings and coverage gaps as their own sections.
   - One section per feature with its basis, per-agent effort, feature total, and risk notes.
   - The rollup table exactly as produced.
   - A prominent total project range callout.
   - The top risks & assumptions as a numbered list.
5. Write the file to `./estimations/<slug>-estimation-<date>.html` (repo root, outside `.claude/`). If a
   file at that exact path already exists (re-run same day), append `-2`, `-3`, etc. rather than
   overwriting silently.
6. Also write a sidecar **cache file** at `./estimations/<slug>-estimation-<date>.json` (same basename as
   the HTML, `.json` extension). This is not for the user to read — it's what `/cestimateupdate` reads
   later to detect exactly which input documents changed without re-reading/re-analyzing everything. Do
   not skip this even though nothing asked for it directly. Structure:

   ```json
   {
     "folder": "<input folder path from $ARGUMENTS>",
     "generatedDate": "<YYYY-MM-DD>",
     "files": [
       { "path": "<path from Step 1>", "sha256": "<hash from Step 1>", "readable": true }
     ],
     "features": [
       {
         "name": "<feature name>",
         "sourceFiles": ["<path(s) this feature's requirement text came from>"],
         "baAnalysis": "<the full ba Requirement Analysis text collected for this feature in Step 2>",
         "estimationBlock": "<the '#### [feature name]' block text for this feature from estimation's Section 4 in Step 3>"
       }
     ],
     "crossCuttingFindings": "<estimation output Section 2, verbatim>",
     "coverageGaps": "<estimation output Section 3, verbatim>",
     "rollupTable": "<estimation output Section 5, verbatim>",
     "totalRange": { "optimisticDays": 0, "likelyDays": 0, "pessimisticDays": 0 },
     "risksAndAssumptions": "<estimation output Section 7, verbatim>"
   }
   ```

   Populate `totalRange` with the three numeric person-day values parsed from estimation's headline total
   (Section 6) — this is what lets `/cestimateupdate` report a total delta without re-summing everything.

### Step 5 — Report to the user

Summarize concisely:
- How many features were extracted and analyzed (Step 1/2), and how many documents were unreadable (with
  their paths) if any.
- The headline total project range (Optimistic – Likely – Pessimistic, person-days).
- The top 2–3 risks from the estimation output.
- The saved file's path (`./estimations/<slug>-estimation-<date>.html`) and that it can be opened directly
  in a browser.
