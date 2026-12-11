---
session: 01a26505-4dba-7590-adc7-f1b01013dced
name: memory-tool-review-fixes
index: 9
date: 2026-12-11T12:12:56.123Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.39
source_sha: d7da8219309a
source_messages: 290
---

Deep-review session for the agent-memory tool: user audited the repo-level memory, raised ~20 issues, assistant proposed handling, user gave per-item decisions and said go. Implementation completed, verified, and committed gradually in logical steps; the repo's own memory was then updated to match the new behavior.

User-confirmed decisions and outcomes:
- Install marker folded into decisions.tsv as an `# installed:` header line (legacy marker file still read for cutoff continuity).
- repo.md/AGENTS.md duplication: keep as is — repo.md stays the single source of truth, AGENTS.md keeps the inline managed block.
- Install flow: global npm install is the primary/recommended path; hook targets the package of the running CLI; the self-copy install was removed.
- Dropped the setup/dev modes entirely: setup script, dev target, tsx runtime scripts, and memory npm scripts all removed; package.json keeps only test/typecheck/build; one universal bin entry, with user-facing strings (including manual catch-up via `--hook`) updated to use it; init warns when running from an ephemeral npx cache.
- "Commit code first, memory follows" added as the first line inside the managed AGENTS.md block so every installed repo gets it.
- Hook vs. AGENTS.md outside-block edits confirmed safe by design (file is withheld from the memory commit; content lands on a later commit).
- Keyfile-only auth: the API-key env fallback removed; model config moved from env to a user-level plain-text file — no env vars remain.
- "Never repeat metadata" prompt line deleted; both update paths strip frontmatter and feed body-only (the `--existing` path was including it).
- model frontmatter bug fixed: lists all models used (first-seen order) instead of last-wins.
- Live sessions are incremental: frontmatter records the summarized message count; updates shape only the new tail (full fallback if the transcript shrank).
- history_sha full-rebake replaced by a per-session history ledger; sessions are fingerprinted before any LLM call — unchanged skip, new/changed re-bake individually, dropped entries removed via prompt.
- Shaped inputs written only in debug mode; removed from backfill/hook.
- manifest.md removed; decisions.tsv is the only triage surface.
- Legacy cost_usd reader fallback dropped; Gemini support removed (unknown agent ids ignored).
- Parked tool-context line dropped from docs; stacked-blocks repair was a one-off with no code to remove.
- Name reuse on reruns is code-deterministic (LLM-supplied name discarded on updates); keep prompting for a name as a format anchor.
- Deferred by user: full Claude Code session support (to implement/test later once a subscription account is available) and engines-floor verification (do later).

Verification: final state has 132 tests passing, typecheck clean, build working, plus an end-to-end smoke test of the built binary (init → hook install → commit → silent no-op). Each code commit was verified independently before committing (stash → typecheck + full suite → commit → unstash), with 129/131/132 tests passing at the three respective points; `cli.ts` and `hook.test.ts` were split at hunk level across commits 2/3 so every intermediate state compiled and the final tree was clean.

Commits (user requested gradual committing): (1) summary pipeline fixes — multi-model frontmatter, prompt cleanup, managed-block rule, Gemini removal; (2) history ledger + incremental summaries (shared files partially staged across commits); (3) universal CLI, key/config, marker, manifest removal, docs; (4) the memory commit produced by the hook. Intermediate commits sentinel-suppressed the memory hook; only the final commit fired it. That hook run was killed by a command timeout mid-LLM (a known failure mode), so the idempotent manual catch-up (`--hook`) completed the update: swept in the orphaned summary from a prior session, re-summarized the still-live earlier session, summarized the current one, regenerated repo.md and the AGENTS.md managed block, and refreshed decisions.tsv.

Follow-ups: re-run init in this repo to re-point its own git hook at the new universal target. The memory docs now describe the new flow (universal CLI, decisions.tsv marker, history ledger), resolving the earlier note that they lagged the code.
