# Memory rules

## Memory is tool-owned

- Never hand-edit `.memory/` contents (summaries, repo.md, inputs) — the memory tooling (`src/cli.ts`) is solely responsible for creating and updating them. If a summary is wrong, regenerate it via the CLI (with corrected inputs/prompt), don't patch files.

<!-- repo-memory:begin (generated from .memory/repo.md — do not edit; updated: 2026-12-25T11:33:50.974Z) -->
Rule: commit code first, memory follows — the post-commit hook generates the memory commits.

Memory layer for AI agents (local-first POC). TypeScript, fetch-only HTTP, zero runtime dependencies. Session summaries + repo-wide memory, automatic memory commits. 135 tests green (integration tests use a fake LLM client). npm publish (repo public from day 1); global npm install is the primary path, users run `init` per repo. Works with pi now, more agents later via adapters.

Scope framing: new repos save memory on commit (automatic hook); existing repos get deterministic triage of all past sessions into save/skip before summarizing, gated by an install cutoff (pre-cutoff history held back by default; `--all` restores). Net new-user flow: zero historical summaries to review on day one.

Install & distribution:
- Package renamed to `repo-memory` (`memory-for-agents` was taken on npm); GitHub repo renamed to match — the remote now resolves at the new name. Name applied to package.json name/bin plus filled-in metadata (description, repository, homepage, bugs, keywords, author), all source/test references, the hook env var, and the user-level config dir (existing config incl. stored key migrated). Legacy old-name marker recognition retained so existing managed blocks/.gitignore entries migrate on next sync/init. MIT license added (LICENSE file, package.json field, README section). README updated for the new name; stale rows for the removed debug/inputs feature deleted (user made additional manual edits).
- npm publish over clone-only / git-URL / single binary / curl|sh. `init` is a real subcommand (replaced the `--init` flag, matching existing docs/hook text): node version check, key prompt, hook install, registry, dry-run triage preview; `--uninstall` with optional full purge; warns when running from an ephemeral npx cache.
- Global npm install is primary; the generated hook targets the package of the running CLI (self-copy install removed). User repos change only hook config + memory artifacts.
- No dev/setup modes: setup script, tsx runtime, memory npm scripts all removed; package.json keeps only test/typecheck/build; one universal bin entry; manual catch-up via `--hook`. Ships built `dist/`; Node range declared via engines for the node:sqlite floor (unconfirmed; verification deferred).
- Package not yet on the registry — npx-from-git works meanwhile. No `npm login` on this machine; publish authentication must happen elsewhere.
- The generated hook script is never committed — kept in the managed gitignore block; re-run init to re-point hooks after package updates.
- Keyfile-only auth: no env vars remain. 0600 key file in a user-level config dir outside any repo; model config also lives in a user-level plain-text file. Hidden no-echo TTY prompt (piped stdin works; passing the key as an argument discouraged). An expired key fails cleanly — nothing written, retryable.

Automatic memory commits (post-commit hook):
- Installed by `init` (sets `core.hooksPath` locally). "Commit code first, memory follows" is the first line inside the managed AGENTS.md block, so every installed repo gets the rule.
- After each commit, the hook binds to all repo sessions whose transcripts changed since their last summary — not the committing session — so hand commits and separate committer sessions both work. Recursion guarded by env sentinel on the hook's own commits (not path rules), so sessions editing AGENTS.md still get memory. Repo-only (ephemeral) keeps are excluded from per-commit summarization.
- Even with no stale sessions, the hook sweeps orphaned tool-owned files into the memory commit.
- Staleness: summary frontmatter records the summarized-message count; live sessions update incrementally — only the new tail is shaped (full fallback if the transcript shrank). `--hook` is the idempotent manual catch-up.
- Session selection reuses decisions.tsv triage (deterministic, git-evidence-based, no LLM); verdicts re-evaluated each commit; the tool decides, no manual ignore list; the day-one setup session default-skips. Manual-override rows are pinned — the pin must be the tab-separated 4th column (`manual` inside the reason text doesn't pin; re-triage silently reverts to the machine verdict); pins are kept verbatim even when machine and manual verdicts agree. A pinned skip auto-retracts: deletes and stages the summary (guarded for untracked/missing files); machine (unpinned) skips never retract since their verdicts recompute each run; dry runs report "would retract" and delete nothing; commit messages mention retractions. The deletion is what triggers the repo.md drop.
- Hook stages only files it wrote; AGENTS.md staged only when outside-block content matches HEAD.
- Known failure mode: a client wait-timeout can kill the hook mid-run (seen live 6×; one hit mid-drop and the rerun caught up cleanly) — `--hook` is the idempotent catch-up; sentinel-suppress the hook deliberately so memory fires only after the last commit of a logical series.

Session-summary layer:
- Pipeline: pi JSONL adapter → normalized transcript → input shaper → summarizer (pawmc-style prompt, OpenRouter, fetch-only) → markdown writer. Pipeline steps are exactly input → prompt → llm-response.
- Tree-awareness: pi sessions are trees (`parentId`); active chain resolved from the tip; branched messages marked — excluded from summary input, counted separately in triage.
- One unstructured summary per session in `.memory/sessions/`. User messages = confirmed intent; assistant content only if user-agreed; conservative about unconfirmed assumptions.
- Exactly one frontmatter block per summary: both update paths strip frontmatter and feed body-only (code-enforced). Damaged files deterministically repaired.
- Private-data filter (prompt-enforced): never include usernames, home dirs, absolute paths, hostnames, emails, keys/tokens — refer generically. Deterministic post-check deferred.
- Frontmatter: session, name, index, date, agent, model (all models used, first-seen order), `session_cost_usd` (exact per-message totals, no double-count, rounded up 2 decimals), summarized-message count. No token/cache fields; cwd dropped.
- Filenames `<index>-<slug>.md`; slug from the model's `Name:` line, fallback first user message; re-runs reuse existing index/name (deterministic on updates — LLM-supplied name discarded; the prompt still asks for a name as a format anchor).
- Input only, no tools — tools-in dropped as a privacy liability; never reintroduce without resolving it.
- No shaped-input dump: debug/inputs plumbing removed entirely (`RunOptions.debug`, `.memory/inputs/` paths, `SummaryArtifacts`/`WrittenSummary` debug fields, gitignore block inputs lines); stale managed-gitignore lines self-normalize on the next block rewrite. `PipelineResult.input` stays as legitimate pipeline output.
- Day-one privacy-audit/remote-setup session intentionally left unsummarized — never summarize its transcript.

Scale & provider decisions (settled): zero-data-retention providers required; batch APIs rejected (only data-training providers expose batching) → plain unbatched flash-model calls. Rust parser rewrite rejected: parsing ~1–2 ms/session, LLM dominates — levers are concurrency and incremental skip (now implemented for live sessions).

Multi-agent discovery & backfill:
- Discovery: pi JSONL stores + opencode SQLite (read-only via node:sqlite; legacy and v2 tables dual-read is intentional, deduped; missing store no crash) → shared normalized transcript. opencode `time_updated` is metadata — triage window end comes from the last message.
- Deterministic triage (no LLM, no key): write-like vs read-only calls; bash mutations split content vs infra; redirect heuristic excludes a preceding `-` (quoted awk `->` text no longer counts as a change; regression-tested); commit-window overlap requires change evidence; landed-later check; outside-repo edits and empty sessions skip; ambiguous defaults to skip. CLI: `--triage <repo> [--dry-run]`. decisions.tsv is the only triage surface (manifest.md removed); corrections flow into it; opaque `agent:sessionId` keys.
- Git-log NUL-separator parsing bug fixed with a regression test (final split 82 keep / 101 skip on the target repo).
- Install cutoff: `# installed:` header line in decisions.tsv is the only cutoff source; pre-cutoff sessions held back by default; manual keep pins override; `--all` restores. No-marker repos: dry run previews a cutoff at now; a real run writes the marker and commits decisions.tsv. Pre-cutoff keeps summarized ephemerally — digests live only in memory, bake into a single repo.md update, no files written (user rejected even a local-only history dir).
- Ranking rules (from real manual deletions in a personal-assistant repo): docs/tests/config-only and ops/bookkeeping sessions demote pre-cutoff keeps to full skip.
- Backfill (`--backfill`): concurrent summarization (5 at a time) of KEEP rows, per-session failure collection, skip-existing idempotency, one chained repo-memory update + agent sync at the end. Validated: 222 raw → 183 deduped → 82 summaries, 0 failures, ~7 min, ~$0.12; second repo 184 sessions → 72 keeps / 112 skips — post-fix re-triage reproduced that split exactly (deterministic). The personal-assistant repo is still markerless: its 72 keeps would only bake ephemerally unless `--all` or pins are used.

Repo-memory layer:
- Single `.memory/repo.md` summarizing all session summaries; no prescribed structure; previous version included as context; privacy rule verbatim plus "keep it succinct".
- Frontmatter: `updated` timestamp, cumulative `sessions_cost_usd`, `sessions:` map `<index>:<8-hex sha256>:<cost>` — cost required, parse demands the full triple (malformed entries self-heal via re-incorporation), plus a history aggregate. History is a per-session ledger: sessions fingerprinted before any LLM call — unchanged skip, new/changed re-bake individually, dropped entries removed via prompt (replaced the old history_sha full-rebake).
- `readRepoMemory` returns null when frontmatter is missing.
- `sessions_cost_usd` = sum of incorporated sessions' own `session_cost_usd`; re-incorporation replaces a session's prior contribution; raw accumulation with 4-decimal storage (per-update rounding once inflated ~10×).
- Drop handling: deleted summaries + their `sessions:` rows drop from body and ledger on the next update; the drop condition (ledger rows whose summary file is gone) is recomputed before any early-return gate, so a deletion committed by an earlier killed run still drops. The drop prompt weakness from first live use (line persisted) is fixed and live-confirmed: deletion → rerun commits it → drop removes body refs, ledger row, cost entry. Interacts with ephemeral keeps.
- Chained onto every session-summary run (two LLM calls); `--repo` for manual catch-up; repo-update failure is a warning, not a command failure.

Agent-memory sync:
- repo.md auto-loads at session start, zero toolcalls, agent-agnostic; repo.md is the single source of truth, injected into each agent's auto-loaded entry file (declarative only).
- Managed block in AGENTS.md between begin/end markers (marker names renamed with the package; legacy old-name markers still recognized so existing blocks and .gitignore entries migrate on next sync/init); block carries repo.md body + `updated` timestamp (staleness check); idempotent in-place replacement, creates AGENTS.md if missing. Shims: `claude → CLAUDE.md` (one-line native import, no duplication); shim files lacking the shim marker are user-owned, never touched. Gemini shim support removed (unknown agent ids ignored).
- Agents must not touch AGENTS.md beyond the managed block; only the block is refreshed by sync.
- CLI: `--sync-agents [--agents claude]`, standalone and LLM-free; auto-chains at the end of every session-summary run and `--repo`, inside the non-fatal try/catch; all writes content-compared — unchanged state is a true no-op.

Codebase conventions:
- src/ restructured into cli/core/agents/triage/install/repo directories; test/ mirrors src/ 1:1 (matching core/agents/triage/install/repo test subdirs, shared test/helpers.ts, shared test/fixtures/ with agent-agnostic transcript literals) — import-path updates only, no build-config changes (build tsconfig compiles src only). writer.test.ts extracted with agent-agnostic transcript-literal fixtures replacing agent-specific parsing in pipeline/writer tests; strict tsconfig committed separately (knip skipped — strict rules surface unused vars; surfaced dead code was removed in the strict-fix pass).
- POC-leftover audit settled (report-only): EphemeralRuntime (npx-cache warning), opencode legacy+v2 dual-read, and the naming fallback chain are intentional design, not leftovers; sentinel env var, `--hook`, and keyfile auth confirmed current. Genuine leftovers found were all cleaned (see above).
- All strict-rule typecheck errors fixed — src and tests typecheck clean (optional props declared `| undefined`, indexed access guarded, `!` only where presence is guaranteed). vitest doesn't typecheck; run typecheck separately. tsc leaves stale output files — clean dist/ after file moves.
- Typed `PipelineStepName` union (not string); fake-LLM stub takes an opts object; tests check actual values rather than key presence; overly unit-testy tests dropped.
- CLI: src/cli.ts stays — it's the bin entry and the generated hook execs it; `--hook`, init/uninstall, key handling, triage/backfill, repo/sync-agents all run through it. POC-era single-session mode removed; main automatic flow unaffected.
- Manual triage pin corrections: fix the row to the tab-separated 4th-column pin format; re-triage after fixing the redirect heuristic confirms machine and manual verdicts agree (pin stays verbatim, harmless).
- Commit in logical steps, each verified to compile independently (stash rest → typecheck → commit → unstash); sentinel-suppress the hook on intermediate commits so memory fires only after the last.

Rules: memory is tool-owned — never hand-edit `.memory/`, regenerate via the CLI. Commit code first, memory follows. Never reintroduce tools-in. PR push/open is manual; never amend already-pushed commits — fix on a branch + PR, force-push with lease.

Pending:
- Deferred by user: full Claude Code session support (needs a subscription account); smoke-test `engines` on a real Node 22 install.
- Package not yet published to the npm registry; publish auth must happen off this machine. Optional tweak: purge confirmation on uninstall.
- Re-run `init` in this repo after globally installing the renamed build (regenerates the local hook at the new target; config dir already migrated).
- This repo: rename/metadata work sits on a fresh branch off updated origin main; committing still in progress at session end.
- This repo: .gitignore still holds uncommitted managed-block normalization (stale old-feature lines) — the hook won't stage files with user edits; whether to commit is an unanswered user call.
- This repo: deleted `.memory/triage/installed` marker unstaged (hook stages only files it wrote; landing unconfirmed) — a real `--triage` run resolves it.
<!-- repo-memory:end -->
