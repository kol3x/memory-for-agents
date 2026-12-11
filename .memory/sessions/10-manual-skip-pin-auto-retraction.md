---
session: 01a2654d-2219-7590-adc7-f1b26b6badf2
name: manual-skip-pin-auto-retraction
index: 10
date: 2026-12-11T13:31:23.545Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.05
source_sha: d2bedf5a6300
source_messages: 81
---

User manually marked the codebase-review-kickoff session as skip in the triage decisions file, but put "manual" inside the reason text instead of as its own column, so the parser treated it as unpinned and the next re-triage would silently revert it to the machine verdict (keep). User then asked to fix the row and make a manual skip pin automatically delete the session summary, reasoning no user should have to do both steps by hand. Context: a pinned skip alone only stops re-summarization; deleting the summary file is what triggers the repo.md drop (body, ledger row, cost entry).

Implemented: corrected the row to the tab-separated 4th-column pin format; added auto-retraction so a pinned skip deletes and stages the summary deletion (guarded for untracked/missing files), plus a docstring note and regression tests — suite green at 136 tests.

Real-world verification hit two issues: the live run timed out mid-run (known client wait-timeout failure mode) after deleting the summary, and the idempotent rerun revealed the repo drop never fired — the gate keyed on the current run's retraction list instead of the actual drop condition (ledger rows whose summary file is gone), and it early-returned before that condition was computed. Fixed by recomputing the drop condition before the gate; added a test covering the "deletion committed by an earlier killed run, drop still pending" case. Remaining: rebuild and finish the run so the still-pending repo drop commits.
