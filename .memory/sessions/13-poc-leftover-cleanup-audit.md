---
session: 01a2acc7-b84e-7412-8dd4-37421b1196a6
name: poc-leftover-cleanup-audit
index: 13
date: 2026-12-25T10:38:19.726Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.14
source_sha: d3347104b7d4
source_messages: 305
---

- User is reviewing an agent-generated codebase before release, looking for POC leftovers and compatibility shims (cited EphemeralRuntime as an example).
- Audit (report only, no changes) found EphemeralRuntime is a legit feature (npx-cache warning), as are the opencode session/session_v2 dual-read and the naming fallback chain; sentinel env var, --hook catch-up, and keyfile-only auth confirmed as current design.
- Four genuine leftovers identified: (1) legacy install-marker file fallback in triage (kept only for versions that never shipped), (2) optional `cost` on the sessions ledger `SessionRef` marking legacy entries, (3) leftover debug/inputs machinery from a removed `--debug` POC flag (test-only plumbing plus a stale comment), (4) frontmatter-less repo.md parse tolerance.
- User approved: "clean up 1,2,3,4".
- Cleanup done: deleted `installMarkerPath()` and the marker-file fallback — install cutoff now reads only the `# installed:` header in decisions.tsv; made `cost` required and tightened ledger parse to require the full `<index>:<hash>:<cost>` format (malformed entries self-heal via re-incorporation), dropped redundant fallbacks; removed debug/inputs plumbing — `RunOptions.debug`, extra pipeline step names (now always input → prompt → llm-response), inputs/debug dir paths, `SummaryArtifacts`/`WrittenSummary` fields, gitignore block lines — and fixed the stale comment; kept `PipelineResult.input` as legitimate pipeline output; `readRepoMemory` now returns null when frontmatter is missing.
- Tests updated accordingly (legacy marker tests replaced with header-only ones, debug assertions removed, legacy-migration repo test renamed); typecheck clean, 135/135 tests pass, dist rebuilt.
- Loose ends flagged: the repo's own `.memory/triage/installed` is an unstaged deletion (staging left to the hook), and the gitignore managed block still has old inputs lines that will self-normalize on the next run; pending re-run-init/post-commit-hook item remains on the release checklist.
- User then said "commit" — commit the cleanup changes.
