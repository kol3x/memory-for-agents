---
session: 01a26505-4dba-7590-adc7-f1b01013dced
name: memory-tool-review-fixes
index: 9
date: 2026-12-11T12:12:56.123Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.39
source_sha: 25d1e581a100
source_messages: 286
---

Deep-review session for the agent-memory tool: user audited the repo-level memory, raised ~20 issues, assistant proposed handling, user gave per-item decisions and said go. Implementation completed, verified, and committed gradually in logical steps.

User-confirmed decisions and outcomes:
- Install marker folded into decisions.tsv as an `# installed:` header line (legacy marker file still read for cutoff continuity).
- repo.md/AGENTS.md duplication: keep as is — repo.md stays the single source of truth, AGENTS.md keeps the inline managed block.
- Install flow: global npm install is the primary/recommended path; hook targets the package of the running CLI; the self-copy install was removed.
- Dropped the setup/dev modes entirely: setup script, dev target, tsx runtime scripts, and memory npm scripts all removed; package.json keeps only test/typecheck/build; one universal bin entry, with user-facing strings (including manual catch-up via `--hook`) updated to use it; init warns when running from an ephemeral npx cache.
- "Commit code first, memory follows" added as the first line inside the managed AGENTS.md block so every installed repo gets it.
- Hook vs. AGENTS.md outside-block edits confirmed safe by design (file is withheld from the memory commit; content lands on a later commit).
- Keyfile-only auth: the API-key env fallback removed; model config also moved from env to a user-level plain-text file — no env vars remain.
- "Never repeat metadata" prompt line deleted entirely; both update paths now strip frontmatter and feed body-only (the `--existing` path was including it).
- model frontmatter bug fixed: lists all models used (first-seen order) instead of last-wins.
- Live sessions are incremental: frontmatter records the summarized message count; updates shape only the new tail (full fallback if the transcript shrank).
- history_sha full-rebake replaced by a per-session history ledger; sessions are fingerprinted before any LLM call — unchanged skip, new/changed re-bake individually, dropped entries removed via prompt.
- Shaped inputs written only in debug mode; removed from backfill/hook.
- manifest.md removed; decisions.tsv is the only triage surface.
- Legacy cost_usd reader fallback dropped; Gemini support removed (unknown agent ids ignored).
- Parked tool-context line dropped from docs; stacked-blocks repair was a one-off with no code to remove.
- Name reuse on reruns is code-deterministic (LLM-supplied name discarded on updates); keep prompting for a name as a format anchor.
- Deferred by user: full Claude Code session support (to implement/test later once a subscription account is available) and engines-floor verification (do later).

Verification: 132 tests pass, typecheck clean, build works, plus an end-to-end smoke test of the built binary (init → hook install → commit → silent no-op).

Commits (user requested gradual committing): (1) summary pipeline fixes — multi-model, prompt cleanup, block rule, Gemini removal; (2) history ledger + incremental summaries (shared files partially staged across commits); (3) universal CLI, key/config, marker, manifest removal, docs. Intermediate commits sentinel-suppress the memory hook; the final commit fires it naturally. Afterward, the post-commit memory hook on that commit timed out — its LLM work was killed mid-run, a known failure mode — so the idempotent manual catch-up (`--hook`) was run to complete that memory update.

Follow-ups: re-run init in this repo to re-point its own git hook at the new universal target; the memory docs still describe the old flow and will refresh via the normal memory flow on the next commit.
