# CLAUDE-UPDATE.md

Staging file for proposed updates to this project's root `CLAUDE.md`. Drop new or revised content here and
run `/cupdate` — it merges what's staged here into `CLAUDE.md`.

> **Upgrading a project that already uses an older version of this template?** Do **not** copy the new
> `CLAUDE.md` over the project's existing `CLAUDE.md`. Paste the entire new `CLAUDE.md` content into the
> "Staged updates" section below and run `/cupdate` — it merges section by section, the project's existing
> customizations always win, and any real conflict is surfaced for you to decide.

## How it works

- `/cupdate` checks this file first. If it exists **and has content** in the "Staged updates" section below,
  the merge runs; if that section is empty, this step is skipped entirely.
- Structure your staged content the same way `CLAUDE.md` is structured — using `##`/`###` headers matching
  existing `CLAUDE.md` sections (or new headers for sections that don't exist yet).
- Merge is per-section:
  - A staged section whose header doesn't exist yet in `CLAUDE.md` → appended as a new section.
  - A staged section whose header already exists and the content is purely additive (new bullets/paragraphs
    that don't contradict what's there) → merged in.
  - A staged section that would **change or remove** existing `CLAUDE.md` content (contradicts it, replaces
    a rule, changes a convention) → this is a **conflict**. Claude does not resolve it unilaterally — it
    stops and asks which version should win (keep existing / take staged / merge manually), one conflict at
    a time or batched, whichever is clearer for the case at hand.
- After a successful merge, this file's "Staged updates" section is cleared back to empty so it's ready for
  the next round — the merged content now lives in `CLAUDE.md` itself, so keeping a copy here would just be
  stale duplication.

## Staged updates

<!-- Add proposed CLAUDE.md changes below this line. Leave empty if nothing is staged. -->
