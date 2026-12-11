# Memory rules

## Memory is tool-owned

- Never hand-edit `.memory/` contents (summaries, repo.md, inputs) — the memory tooling (`src/cli.ts`) is solely responsible for creating and updating them. If a summary is wrong, regenerate it via the CLI (with corrected inputs/prompt), don't patch files.

<!-- memory-for-agents:begin (generated from .memory/repo.md — do not edit; updated: 2026-12-11T09:29:04.633Z) -->
Memory layer for AI agents (local-first POC), leveraging prior pawmc experience. Layers: session summaries + repo-wide memory, with automatic memory commits. TypeScript (fetch-only HTTP); the CF Workers port plan is dropped — staying TS for now, a later rewrite viewed as cheap (deterministic, checkable via parity runs). Distribution: npm publish (repo public from day 1); users self-install to a user-level dir via `--init`. Works with pi now, more agents later via adapters. 128 tests green (integration tests use a fake LLM client).

Scope framing: new repos save memory on commit (automatic via hook); existing repos get deterministic triage of all past sessions (searches, Q&A, dropped work) into save/skip before any summarizing, gated by an install-marker cutoff (pre-marker history held back by default). Net new-user flow: zero historical summaries to review on day one.

Install & distribution:
- npm publish chosen over clone-only / git-URL install / single binary / curl|sh. `--init` (npx-driven): node version check, key prompt, self-install into a user-level dir (key-file convention) with registry, hook install, dry-run triage preview; `--uninstall` with optional full purge.
- The generated hook points at the installed copy (execs `node dist/cli.js`); user repos change only hook config + memory artifacts. HookTarget abstraction keeps dev-mode behavior unchanged.
- Ships built `dist/`; tsx dropped as a runtime dependency; Node requirement declared via `engines` (node:sqlite floor — unconfirmed on a real install). Packaging: bin, files, engines, prepublishOnly build, build tsconfig; minimal README. Package not yet on the registry — npx-from-git works meanwhile.

Automatic memory commits (post-commit hook):
- Hook installed by `npm run setup` (dev) or `--init` (users), `core.hooksPath` set locally; `npm run memory` runs it manually (`--dry-run` supported). AGENTS.md rule is "commit code first, memory follows".
- After each commit, the hook binds to all repo sessions whose transcripts changed since their last summary — not the committing session — so hand commits and separate committer sessions both work. Recursion guarded by env sentinel on the hook's own commits (not path rules), so sessions editing AGENTS.md still get memory. Repo-only (ephemeral) keeps are excluded from per-commit summarization.
- Even with no stale sessions, the hook sweeps orphaned tool-owned files into the memory commit.
- Staleness via `source_sha` fingerprint in summary frontmatter; summaries 1–4 got a one-time refresh (they predate source_sha).
- Session selection reuses decisions.tsv triage (deterministic, git-evidence-based, no LLM cost); verdicts are provisional, re-evaluated each commit, manual-override rows pinned. User rejected a manual ignore list — the tool decides; the day-one setup session default-skips. Triage reads only call metadata (counts, paths) — tools stay out of LLM input. Triage/summarize are standalone modules for reuse.
- Hook stages only files it wrote; AGENTS.md staged only when content outside the managed block matches HEAD — verified live both ways. decisions.tsv commits only alongside memory updates.
- Live verification: stale-summary regeneration on first commit; idempotent catch-up landing a tool-only memory commit; code commits interleaved with memory commits, orphan sweep riding along; autonomous discovery of an unworked-on session (later dropped as false positive); no recursion across hook-triggered commits.
- False-positive drop (first live manual pin): the discovered session held local setup details that must never be committed — pinned skip in decisions.tsv, its summary and `sessions:` ledger row deleted. Exposed the repo update as add-only; drop handling added.
- Known failure mode: a client wait-timeout can kill the hook mid-run (seen live twice — wrote one summary without committing); `npm run memory` is the idempotent catch-up, and the hook can be sentinel-suppressed for the remaining commits of a batch — used deliberately to suppress intermediate commits of a logical series so memory fires only after the last. Standing cost: a still-live session gets re-summarized on every commit — one extra LLM call per commit until the session ends.
- The generated hook script is never committed (embeds local paths) — kept in the managed gitignore block; fresh clones re-arm via setup. API key: 0600 file in a user-level config dir outside any repo, resolved env-var-first; `npm run key` is a hidden no-echo TTY prompt (piped stdin works; passing the key as an argument discouraged). An expired stored key fails cleanly — nothing written, retryable (seen live in a backfill run).

Session-summary layer:
- Pipeline: pi JSONL (v3) session adapter → normalized transcript → input shaper → summarizer (pawmc-style prompt, OpenRouter, env-configured key/model, fetch-only) → markdown writer. CLI: `tsx src/cli.ts <session.jsonl> [--debug] [--existing <file>]`; debug dumps every step.
- Tree-awareness: pi session files are trees (`parentId`); the adapter resolves the active chain from the tip (fallback: all active if no id'd tip). Branched messages are marked, not dropped — excluded from summary input, counted separately in triage; chain walk continues through non-message entries, marking only messages as branched.
- One unstructured summary per session in `.memory/sessions/` — no fixed sections. User messages = confirmed intent; assistant content only if user-agreed; conservative about unconfirmed assumptions.
- Exactly one frontmatter block per summary, enforced both ways: update context is body-only and the prompt forbids repeating metadata. Root cause of stacked blocks was update mode feeding the whole existing file; damaged files deterministically repaired (keep the newest source_sha-bearing block plus text after the last). Fix verified live.
- Private-data filter (prompt-enforced): never include usernames, home dirs, absolute paths, hostnames, emails, keys/tokens — refer generically. Deterministic post-check deferred.
- Frontmatter fields: session, name, index, date, agent, model, `session_cost_usd` (exact per-message totals, no double-count, rounded up 2 decimals), `source_sha`. No token/cache fields; cwd dropped for shareability.
- Filenames `<index>-<slug>.md`; slug from the model's `Name:` line, fallback first user message; re-runs reuse existing index/name.
- Input only, no tools — tools-in dropped as a privacy liability; never reintroduce without resolving it. Parked: opt-in tool-context layer stored separately.
- Shaped input written every run to gitignored `.memory/inputs/` (transparency layer; treated as a privacy risk — structural fix for sharing deferred; never committed).
- Day-one privacy-audit/remote-setup session intentionally left unsummarized — never summarize its transcript.

Scale & provider decisions (settled): zero-data-retention providers required; batch APIs rejected — only data-training providers expose batching → plain unbatched flash-model calls. Rust parser rewrite rejected: parsing ~1–2 ms/session, LLM calls dominate wall clock — the levers are concurrency and incremental skip.

Multi-agent discovery & backfill:
- Discovery: pi JSONL stores + opencode SQLite (read-only via node:sqlite; legacy and v2 tables, deduped; missing store no longer crashes discovery) → shared normalized transcript. opencode `time_updated` is metadata, not last activity — triage window end comes from the last message; multi-day resumed opencode sessions are genuine.
- Deterministic triage (no LLM, no API key): write-like vs read-only tool calls; bash mutations split content vs infra (installs, pulls, commit-only sessions = infra → skip); commit-window overlap where keep requires change evidence; landed-later check by whether later commits touched the same paths; outside-repo edits and empty sessions skip; stderr-redirect false positives fixed. Ambiguous defaults to skip; only human-in-the-loop is editing the review manifest, corrections flow into decisions.tsv. CLI: `--triage <repo> [--dry-run]`.
- Git-log parser bug (NUL separator silently dropped ~75% of commits) fixed with a regression test — review bucket 29 → 2; final split 82 keep / 101 skip.
- Install-marker cutoff: a committable install marker in the tool's memory dir (written at setup/install and first hook touch, never in dry runs) splits history — pre-marker sessions are held back by default; manual keep pins always override; `--all` restores full committed historical summaries. Pre-marker keeps are summarized ephemerally: digests live only in memory and bake into a single repo.md update — no per-session summary files written or tracked (user rejected even a local-only history dir).
- Ranking hardened from the user's manual deletions in a personal-assistant repo: docs/tests/config-only sessions and ops/bookkeeping sessions (≤1 write, no content-mutating bash, ≥10 bash calls) demote pre-marker keeps to full skip. Against 14 real deletions the rules auto-skip 5; 3 kept sessions collide with the rules (pinnable to override).
- Outputs: local-only `manifest.md` review file (snippets — private, never committed) plus committable `decisions.tsv` with opaque `agent:sessionId` keys — the durable historical opt-in record.
- Backfill (`--backfill`): concurrent summarization (5 at a time) of KEEP rows, per-session failure collection, skip-existing idempotency, one chained repo-memory update + AGENTS.md sync at the end. Target repo: 33 pi + 222 opencode sessions → 183 after dedupe → 82 summaries, 0 failures, ~7 min, ~$0.12. Second validation: a personal-assistant repo reset to pre-tool state — 184 sessions triaged to 72 repo-only keeps / 112 skips. Quirk: single-session rerun always spends an LLM call even when unchanged (hash-skip candidate).
- Auto-gitignore: managed `ensureGitignore` block on every write path. DRY refactor: shared `writeSummaryArtifacts` (writer.ts), `chainRepoMemory` (cli.ts); `pool()` lives in backfill.

Repo-memory layer:
- Single `.memory/repo.md` summarizing all session summaries; no prescribed structure; previous version included as context; privacy rule applies verbatim plus "keep it succinct".
- Frontmatter: `updated` timestamp, cumulative `sessions_cost_usd`, `sessions:` map `<index>:<8-hex sha256>:<cost>`, plus aggregate `history: <count>:<cost>` and `history_sha` covering the ephemeral pre-marker digest set — unchanged sha skips the rebake, changed set triggers a full rebake (accepted as overkill for now; per-session fingerprints are the later incremental fix). Re-incorporation when a session's hash or recorded cost differs; never rerun all; unchanged state → clean no-op (zero LLM calls, no file write).
- Drop handling: the repo update honors summary deletions — a session whose summary and `sessions:` row were removed is dropped from body and ledger on the next update (previously add-only).
- `sessions_cost_usd` = sum of the incorporated sessions' own `session_cost_usd`, not the cost of generating the summary; re-incorporation replaces a session's prior contribution. History: per-update round-up inflated the total ~10× (fixed by raw accumulation, 4-decimal storage); an interim ledger of CLI LLM spend was reverted; field renames (`sessions_cost_usd` repo-side, `session_cost_usd` session-side) make semantics explicit — reader keeps a legacy fallback for `cost_usd`.
- Chained onto every session-summary run (two LLM calls); `--repo` / `npm run repo` for manual catch-up; repo-update failure is a warning, not a command failure. No debug recording for this layer.

Agent-memory sync:
- repo.md auto-loads at session start with zero toolcalls, agent-agnostic. repo.md is the single source of truth; its content injected into each agent's auto-loaded entry file — declarative files, no per-agent runtime code. Plain pointer (costs a toolcall) and per-agent hooks rejected.
- `src/agents.ts`: managed block in AGENTS.md between `memory-for-agents:begin/end` markers containing the repo.md body plus its `updated` timestamp (staleness check); idempotent in-place replacement, creates AGENTS.md if missing. Shims: `claude → CLAUDE.md`, `gemini → GEMINI.md`, each a one-line `@.memory/repo.md` native import (no duplication); shim files lacking the `memory-for-agents:shim` marker are user-owned, never touched; `kind` field leaves room for future inline shims.
- AGENTS.md incident: user trimming was mistaken for a clobber and overwritten. Correction: agents must not touch AGENTS.md — it holds only the user's rule plus the managed block; only the block gets refreshed by sync.
- `src/repo.ts` — `RepoMemory` exposes the `updated` timestamp.
- CLI: `--sync-agents [--agents claude,gemini]`, standalone and LLM-free; auto-chains at the end of every session-summary run and `--repo`, inside the non-fatal try/catch. Shims created only when named via `--agents`; existing shims refresh on every chain. All writes content-compared — unchanged state is a true no-op. `npm run sync-agents`.

Rules: memory is tool-owned — never hand-edit `.memory/` contents, regenerate via the CLI. Commit code first, memory follows (hook produces the memory commit). Commit in logical steps, each verified to compile independently (stash rest → typecheck → commit → unstash); sentinel-suppress the hook on intermediate commits of a series so memory fires only after the last. Never reintroduce tools-in; PR push/open is manual; never amend already-pushed commits — fix on a branch + PR, force-push with lease.

Pending:
- Target-repo artifacts (summaries, decisions.tsv, repo.md with baked history, install marker) uncommitted pending user review of repo.md. Tool branches `multi-agent-backfill` and `install-flow` fully committed; PR/push manual.
- Confirm the Node sqlite floor on a real install; package not yet published to the registry; optional tweaks: prompt despite env key, purge confirmation.
- Repo-update drop instruction proved too weak on first live use — the dropped session's line persisted in the repo body; the fix was in flight when that session ended — unconfirmed.
- Structural privacy design for ever sharing raw inputs; optional deterministic secret-pattern post-check.
<!-- memory-for-agents:end -->
