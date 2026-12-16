---
session: 01a2654d-2219-7590-adc7-f1b26b6badf2
name: manual-skip-pin-auto-retraction
index: 10
date: 2026-12-11T13:31:23.545Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.12
source_sha: cd0049246022
source_messages: 150
---

User had manually pinned a session as skip in the triage decisions file, but wrote "manual" as free-text reason instead of the tab-separated 4th-column pin format, so the pin didn't parse and re-triage would silently revert it to the machine keep verdict. User asked to fix the row and make a manual skip pin automatically delete the session summary — a pinned skip alone only stops re-summarization; deleting the summary file is what triggers the repo.md drop (body, ledger row, cost entry).

Implemented: row corrected to the pin format; the hook now auto-retracts on a pinned manual skip with an existing summary (deletes and stages the deletion, guarded for untracked/missing files, recorded in a `retracted` field); machine (unpinned) skips never retract since their verdicts recompute each run. Dry runs report "would retract" and delete nothing; commit messages mention retractions. Also fixed the repo-drop gate, which keyed on the current run's retraction list and early-returned before computing the real drop condition (ledger rows whose summary file is gone); it now recomputes that condition before the gate, covering deletions committed by an earlier killed run.

Live run confirmed end to end: the first run hit the known client wait-timeout after deleting the summary; the rerun committed the deletion and then the repo.md drop — the ledger now lists every session except that one, with its cost entry and body references gone. Regression tests cover retraction + drop + idempotent rerun, the killed-run drop catch-up, and machine-skip-doesn't-retract.

User then asked why that session was ever considered worth saving since it edited nothing. Root cause: keep requires madeChanges plus an in-window commit; all its commands were reads, but the REDIRECT heuristic read the `->` arrow inside a quoted awk program text as a file redirect (the preceding `-` wasn't excluded, and the quoted target fell through to the in-repo assumption), so it counted as a change. With approval, `-` was added to the excluded preceding characters in the regex, with regression tests (the exact awk one-liner plus echo/pretty-print guards); 137 tests green, and dry-run triage now reaches the skip verdict unpinned — machine and manual pin agree, and the row stays pinned harmlessly (pins are kept verbatim).

User then had the tool triage the personal-assistant repo (their largest) to validate the fix: 184 sessions → 72 keep / 112 skip, matching earlier backfill numbers exactly — deterministic, with nothing newly skipped. That repo has no install marker yet (empty triage dir, no decisions.tsv); the dry run previews a cutoff at now, so the 72 keeps are repo-memory-only and would only feed an ephemeral backfill bake unless --all or pins are used; a real run would write the marker and commit decisions.tsv, after which only new sessions get per-commit summaries by default. User confirmed that was the check they wanted and instructed committing all pending changes.

Final state: all pending work was committed as two logical commits — the triage redirect-regex fix (sentinel-suppressed intermediate commit) and the hook manual-skip auto-retraction feature (followed by a normal memory commit). Working tree clean; changes not pushed, left as user's call.
