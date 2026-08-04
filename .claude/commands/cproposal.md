# /cproposal — Bid proposal generator (docs → ba → estimation → proposal → HTML)

Orchestrates a 3-stage pipeline over a folder of a prospective client's project documents (RFP/tender/brief):
**ba** (per extracted requirement/use case — current-state/reuse fit, exactly as `/crun`'s Step 1 and
`/cestimate`'s Step 2 already do) → **estimation** (person-day effort/cost basis across all requirements) →
**proposal** (persuasive, client-facing bid document that differentiates this team on price, use-case fit,
qualifications, and reliability), then renders the result into a self-contained HTML file saved at the
**repo root** (same level as `.claude/`).

## Workflow

Given the input folder path: **$ARGUMENTS**

Execute the following steps sequentially. Do not skip Step 0 or Step 1 — later steps depend on their output.

### Step 0 — Resolve agents and validate the input folder

1. Read `.claude/.env` and resolve `PROJECT_NAME`, `FRONTEND_AGENT`, `BACKEND_AGENT`, `FRONTEND_PATH`,
   `BACKEND_PATH`.
2. Treat `$ARGUMENTS` as the input folder path (required — if empty, stop and ask the user for a folder path
   before doing anything else).
3. Verify the folder exists and is non-empty (e.g. `ls`/Glob check). If it does not exist, or exists but
   contains zero files, stop here and tell the user exactly that — do not fabricate a proposal from nothing.
4. This pipeline writes a client-facing document containing pricing/credential claims. If the user's request
   or the input folder doesn't include a day/hour rate or company profile (legal name, past references,
   certifications), don't block on it — proceed and let the `proposal` agent placeholder those fields (see
   its "never fabricate" rule), but mention this gap in the Step 6 report so the user knows to fill it in
   before sending the document to the client.

### Step 1 — Discover documents and extract requirements/use cases

Do this synthesis yourself (main assistant), before any fan-out — this is the shared input every `ba` call
in Step 2 and the `estimation`/`proposal` calls in Steps 3-4 will be scoped against:

1. `Glob` the input folder recursively; `Read` every file found. For any file `Read` cannot handle
   (`.docx`, `.xlsx`, `.pptx`, other binary formats, or anything that errors), record it as **unreadable**
   with its path — do not skip it silently, and do not guess its contents.
2. If zero files were readable (even though the folder was non-empty), stop and report the full list of
   unreadable files to the user, asking them to convert at least one to `.md`/`.txt`/`.pdf` before retrying
   — do not proceed to Step 2 with no evidence.
3. From the readable documents, extract:
   - A list of **discrete requirements/use cases** the client is asking for — the same granularity `ba`
     normally analyzes one at a time in `/crun` / `/cestimate`.
   - Any explicit **budget, timeline, or evaluation-criteria signals** (e.g. "budget not to exceed X",
     "must go live by Q3", "evaluated 40% price / 30% technical / 30% experience") — this shapes how
     `proposal` should weight its sections later.
   - The **client/project name**, if stated, for the document title.
   Ground all of this only in what the documents actually say; never invent a requirement not traceable to
   the text.
4. If the extracted list is large, group closely related requirements into a single combined entry before
   Step 2, rather than spawning one `ba` call per atomic bullet point (same judgment call as `/cestimate`
   Step 1.4).
5. Present nothing to the user yet — carry this list, plus the budget/timeline/evaluation signals, into
   Step 2 internally.

### Step 2 — Analyze solution fit (ba)

For each requirement/use case from Step 1, spawn the `ba` agent with this exact prompt (same template
`/crun`/`/cestimate` use):

> You are ba, the business analyst for $PROJECT_NAME.
>
> A new task/requirement has come in:
>
> ---
> [INSERT REQUIREMENT/USE-CASE NAME + ITS EXTRACTED DESCRIPTION/TEXT FROM STEP 1]
> ---
>
> Read the actual current state of the backend (`$BACKEND_PATH/`) and frontend (`$FRONTEND_PATH/`) per your
> agent instructions — do not assume from CLAUDE.md alone. Produce a complete **Requirement Analysis**
> following your standard output format, including the Handoff notes for `uimbx` and the implementation
> agent(s) declared in `.claude/.env`.

Collect the full Requirement Analysis from each `ba` call. Run sequentially or in parallel batches per the
grouping decided in Step 1 — either way, collect every Requirement Analysis before Step 3.

### Step 3 — Estimate effort/cost basis (estimation)

Spawn the `estimation` agent once with this exact prompt:

> You are estimation, the effort estimator for $PROJECT_NAME.
>
> The input document folder for this project is: `$ARGUMENTS`
>
> The `ba` agent has already produced the following Requirement Analyses, one per extracted requirement/use
> case:
>
> ---
> [INSERT ALL COLLECTED REQUIREMENT ANALYSES FROM STEP 2, CONCATENATED, EACH CLEARLY LABELED]
> ---
>
> Read every document in the input folder yourself per your agent instructions (Glob + Read), flagging any
> file you cannot parse. Use the raw documents specifically to catch cross-cutting requirements (compliance,
> security, performance, NFRs) that don't fit neatly into any single requirement's ba analysis above. Resolve
> `FRONTEND_AGENT`/`BACKEND_AGENT` from `.claude/.env` and produce a complete **Project Estimation** following
> your standard output format — per-feature person-day ranges split by implementer, a rollup table, a total
> project range, and top risks/assumptions.

Collect the full Project Estimation text from `estimation`'s output.

### Step 4 — Write the bid proposal (proposal)

Spawn the `proposal` agent once with this exact prompt:

> You are proposal, the bid/proposal writer for $PROJECT_NAME.
>
> The client/project this bid is for: `[INSERT CLIENT/PROJECT NAME FROM STEP 1, OR "the prospective client"
> if not stated]`
>
> The client's project brief, as extracted from their documents:
>
> ---
> [INSERT THE FULL SET OF EXTRACTED REQUIREMENTS/USE CASES + ANY BUDGET/TIMELINE/EVALUATION SIGNALS FROM
> STEP 1]
> ---
>
> The `ba` agent's solution-fit analysis, one per requirement/use case:
>
> ---
> [INSERT ALL COLLECTED REQUIREMENT ANALYSES FROM STEP 2]
> ---
>
> The `estimation` agent's effort/cost basis:
>
> ---
> [INSERT THE FULL PROJECT ESTIMATION TEXT FROM STEP 3]
> ---
>
> [IF THE USER SUPPLIED a day/hour rate or company profile in their request, INSERT IT HERE VERBATIM;
> otherwise state: "No day rate or company profile was supplied — placeholder these fields per your
> instructions."]
>
> Read `.claude/PROJECT.md` for domain context per your agent instructions, and produce a complete
> **Bid Proposal** following your standard output format. Emphasize differentiation on price, use-case fit,
> technical qualifications, and reliability, per your "never fabricate what you cannot verify" rule.
>
> Output each of your 8 sections under its own clearly labeled heading exactly as your standard format
> defines (Executive summary / Understanding your requirements / Proposed solution / Why us / Reliability &
> delivery assurance / Pricing & timeline / Competitive advantage summary / Next steps) — this lets the
> section text be extracted and cached individually for later targeted revisions.

Collect the full Bid Proposal text from `proposal`'s output, including its "Before sending" placeholder list.
Split it into its 8 labeled sections — needed for Step 5's cache file, which is what lets `/cproposalupdate`
later revise one section without re-running `ba`/`estimation`/`proposal` on the whole thing.

### Step 5 — Render and save the HTML proposal

Do this yourself (main assistant) — do not spawn another agent for this, same convention as `/cestimate`
Step 4 and `/cinit`'s `RUN.md` write.

1. Derive a `<slug>` from the client/project name (Step 1) if known, else from the input folder's basename
   (lowercase, non-alphanumeric runs collapsed to a single `-`, trimmed of leading/trailing `-`).
2. Derive `<date>` as today's date in `YYYY-MM-DD` form.
3. Render the `proposal` agent's Bid Proposal output into a **self-contained, professional HTML file** —
   this is a client-facing sales document, so invest in a polished look, not just a readable report:
   plain semantic HTML5 with a single inline `<style>` block (a clean cover/title section with client name
   and date, clear section headings, a styled table for the Competitive Advantage Summary, a visually
   distinct callout for the pricing/timeline headline, and a distinct "Before sending" checklist block for
   the placeholders list so it's impossible to miss before the file is shared externally) — no external
   stylesheet, no CDN script, no JavaScript.
4. Write the file directly at the **repo root** (the same directory level as `.claude/`, i.e. a sibling —
   not nested in a subfolder): `./proposal-<slug>-<date>.html`. If a file at that exact path already exists
   (re-run same day), append `-2`, `-3`, etc. rather than overwriting silently.
5. Also write a sidecar **cache file** at `./proposal-<slug>-<date>.json` (same basename as the HTML, `.json`
   extension). This is not for the user to read — it's what `/cproposalupdate` reads later to revise one
   section of the proposal (e.g. "make pricing punchier," "add this reference client to Why us") without
   re-running `ba`/`estimation`/`proposal` from scratch. Do not skip this even though nothing asked for it
   directly. Structure:

   ```json
   {
     "client": "<client/project name from Step 1, or null>",
     "generatedDate": "<YYYY-MM-DD>",
     "inputFolder": "$ARGUMENTS",
     "htmlPath": "./proposal-<slug>-<date>.html",
     "requirementsBrief": "<extracted requirements/use cases + budget/timeline/evaluation signals from Step 1, verbatim>",
     "baAnalyses": "<all collected Requirement Analyses from Step 2, concatenated>",
     "estimationOutput": "<the full Project Estimation text from Step 3>",
     "rateOrCompanyProfile": "<user-supplied day rate / company profile text if given, else null>",
     "sections": {
       "executiveSummary": "<section 1 text from proposal's output>",
       "understandingRequirements": "<section 2 text>",
       "proposedSolution": "<section 3 text>",
       "whyUs": "<section 4 text>",
       "reliability": "<section 5 text>",
       "pricingTimeline": "<section 6 text>",
       "competitiveAdvantageTable": "<section 7 text>",
       "nextSteps": "<section 8 text>"
     },
     "placeholders": ["<each [PLACEHOLDER] field proposal flagged under 'Before sending'>"],
     "revisions": []
   }
   ```

   Leave `revisions` as an empty array — `/cproposalupdate` appends an entry to it on every targeted update,
   so the cache also doubles as a revision history.

### Step 6 — Report to the user

Summarize concisely:
- How many requirements/use cases were extracted and analyzed (Step 1/2), and how many documents were
  unreadable (with their paths) if any.
- The headline effort/price range from Step 3/4, and whether a real day rate was available or a placeholder
  was used.
- The full list of `[PLACEHOLDER]` fields the `proposal` agent flagged under "Before sending" — call these
  out explicitly and tell the user this document must not be sent to the client until they're filled in.
- The saved file's path (`./proposal-<slug>-<date>.html`, repo root) and that it can be opened directly in
  a browser.
