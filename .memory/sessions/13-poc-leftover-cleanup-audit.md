---
session: 01a2acc7-b84e-7412-8dd4-37421b1196a6
name: poc-leftover-cleanup-audit
index: 13
date: 2026-12-25T10:38:19.726Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.15
source_sha: 5a3373958de8
source_messages: 309
---

- User is reviewing an agent-generated codebase before release, looking for POC leftovers and compatibility shims (cited EphemeralRuntime as an example).
- Audit (report only, no changes) found EphemeralRuntime is a legit feature (npx-cache warning), as are the opencode session/session_v2 dual-read and the naming fallback chain; sentinel env var, --hook catch-up, and keyfile-only auth confirmed as current design.
- Four genuine leftovers identified and approved for cleanup: (1) legacy install-marker file fallback in triage, (2) optional `cost` on the sessions ledger `SessionRef`, (3) leftover debug/inputs machinery from a removed `--debug` POC flag, (4) frontmatter-less repo.md parse tolerance.
- Cleanup done: deleted the install-marker fallback — install cutoff now reads only the `# installed:` header in decisions.tsv; made `cost` required and tightened ledger parse to require the full `<index>:<hash>:<cost>` format (malformed entries self-heal via re-incorporation); removed debug/inputs plumbing (`RunOptions.debug`, extra pipeline step names — now always input → prompt → llm-response, inputs/debug dir paths, `SummaryArtifacts`/`WrittenSummary` fields, gitignore block lines) and fixed the stale comment; kept `PipelineResult.input` as legitimate pipeline output; `readRepoMemory` now returns null when frontmatter is missing.
- Tests updated accordingly (legacy marker tests replaced with header-only ones, debug assertions removed, legacy-migration repo test renamed); typecheck clean, 135/135 tests pass, dist rebuilt.
- User said "commit": committed as `59be577` on `review-and-fixes2`, followed by an automatic memory commit (`37a46aa`) that landed two session summaries plus the repo/AGENTS.md update.
- Open items: the post-commit hook withheld `.gitignore` from the memory commit because the user has uncommitted edits in that file (the stale managed block with old `.memory/inputs/` lines), so it remains modified — whether to commit that normalization now was put to the user and is unanswered; staging of the repo's own `.memory/triage/installed` deletion was left to the hook but its landing wasn't confirmed; the pending re-run-init/post-commit-hook item remains on the release checklist.
