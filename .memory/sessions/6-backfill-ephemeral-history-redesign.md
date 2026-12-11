---
session: 01a25f2f-1c5f-722a-98b2-e01a5bcd0a68
name: backfill-ephemeral-history-redesign
index: 6
date: 2026-12-10T09:00:52.703Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.31
source_sha: 54e2b8997ff2
---

Session goal: make backfill usable for new users — reviewing tens of historical session summaries before sharing a repo is a chore/delete impulse, and no importance filter can fix that since the real concern is privacy review.

Design settled during the session (user-confirmed):
- An install marker in the tool's memory dir (committable, written by setup and first hook touch, never in dry runs) creates a triage cutoff: pre-marker sessions are held back by default; manual keep pins always override. Net new-user flow: zero historical summaries to review on day one.
- Of the proposed flags, the user kept only `--all` (dropped `--since`): it restores full committed historical summaries.
- History still feeds repo memory — the user insisted, since one file to review is the point of backfill — via ephemeral digests: pre-marker keeps are summarized in memory only, baked into a single repo.md update, and never written, tracked, or stored as per-session files (the user explicitly rejected even a local-only history dir).
- repo.md frontmatter gains aggregate `history: <count>:<cost>` and `history_sha`; an unchanged sha skips the rebake, a changed set triggers a full rebake — accepted as overkill for now, with per-session fingerprints noted as the later incremental fix.
- Ranking hardened from the user's manual deletions in the personal-assistant repo: docs/tests/config-only sessions and ops/bookkeeping sessions (≤1 write, no content-mutating bash, ≥10 bash calls — tightened after a false positive on a kept 2-write session) demote pre-marker keeps to full skip. Against the 14 real deletions, the rules auto-skip 5; 3 sessions the user kept also collide with the rules (pinnable to override).

Implemented across triage, backfill, repo, hook, and cli plus tests (111 green); the hook excludes repo-only keeps from per-commit summarization. Validated on the personal-assistant repo after the user reset it to pre-tool state: 184 sessions triaged to 72 repo-only keeps and 112 skips; the first backfill run failed on an expired stored API key (nothing written, fully retryable), then the user refreshed the key and reran successfully. That repo's artifacts (repo.md with baked history, decisions.tsv, install marker) remain uncommitted there, awaiting the user's repo.md review.

Changes committed in 5 logical steps (triage → repo → backfill → hook → cli), each verified to compile independently (stash rest → typecheck → commit → unstash). The first commit's post-commit hook was killed by its timeout mid-run (known failure mode: it wrote one session summary without committing), so the hook was suppressed with a sentinel for the remaining code commits, and the documented memory catch-up run afterward completed, landing the summary, repo update, agent sync, install marker, and decisions.tsv in one memory commit. Working tree is clean.
