---
session: 01a27efb-3589-73a5-8c69-29eefecf3826
name: pipeline-refactor-and-restructure
index: 11
date: 2026-12-16T13:12:02.186Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.1
source_sha: 525b81b97a93
source_messages: 179
---

The user reviewed the codebase (pipeline.ts, pipeline.test.ts, types.ts) and shared detailed feedback:
- Want dead-code detection surfaced in CI, similar to tests.
- Questioned whether tests should cover all supported agents or abstract them, since tests only mock one agent ("pi").
- Confusing `stubLlm` signature taking a "user" object with a nested "user" field.
- Misleading comment about the transcript never leaving the machine (nothing does I/O anyway).
- Suggested `?.content` instead of `!` in a debug-mode test, checking the actual cwd value rather than just the "cwd:" key, dropping a "rounds costs" unit test as too unit-testy, and questioned the placement of an index test in pipeline.test.ts.
- `pipelineStep.name` should be a limited union type, not a string.
- Added stricter TypeScript rules to tsconfig.
- Overall: divide non-interacting parts of the app into separate file-structure areas.

The assistant responded with a plan covering: typed `PipelineStepName` union, stub taking `opts`, comment fix, cwd value check, splitting tests into writer.test.ts with agent-agnostic transcript literals, restructuring src/ into cli/core/agents/triage/install/repo directories, and adding knip for dead-code detection.

User decisions:
- Skip knip — stricter ts rules already surfaced the unused variables.
- Proceed with the remaining steps ("go").

Work completed:
- Strict tsconfig committed separately.
- Typed `PipelineStepName` union (`"transcript" | "input" | "prompt" | "llm-response" | "name"`), comment fix, stub signature change, and cwd value check applied.
- Test split: writer.test.ts extracted (markdown writer, indexing, `roundCostUp`), with a new test/helpers.ts holding an agent-agnostic transcript literal so pipeline/writer tests no longer touch the pi adapter; assertions updated to `agent: "test"`. The rest of test/ remains flat.
- Full restructure into cli/core/agents/triage/install/repo directories with import updates. Two package-root resolution sites (install/hook.ts, install/init.ts) needed a path fix after moving one level deeper; fixed and verified. dist/ cleaned and rebuilt since tsc doesn't remove stale flat files. Tests (137/137) and build verified green.
- Strict tsconfig rules surfaced ~134 pre-existing typecheck errors (tests unaffected since vitest doesn't typecheck), dominated by `exactOptionalPropertyTypes` (optional props built with explicit `undefined`) and `noUncheckedIndexedAccess` (bare array index access).

User decision: "fix the errors surfaced by ts."

All 134 errors fixed in a single commit (net −29 lines): typecheck is now 0 across src and tests, with 137/137 tests, build, and CLI verified green. Approach: optional props on the data interfaces now carry explicit `| undefined` (the `exactOptionalPropertyTypes` bulk); real guards where invariants allowed — iterating settled results via `entries()` instead of indexing (backfill.ts), fallback defaults, pushing only defined positionals; commented non-null assertions only where presence is guaranteed (loop bounds, regex-matched groups in repo.ts, test fixture indices). One batch of repo.ts edits was rolled back and reapplied atomically. The stricter flags also exposed genuine dead code, removed in the same pass: unused interfaces and a helper in the opencode adapter, an unread `renderDecisions` parameter in triage.ts, an unused constant in input.ts, and unused test imports.

Test organization: the user asked whether the remaining flat test/ files should be organized too, or whether tests should live alongside the source in a single tree. The assistant proposed (A) mirroring the src split inside test/ — test/helpers.ts, a shared test/fixtures/ dir, and core/agents/triage/install/repo subdirectories matching src, done via file moves and import-path updates with no build-config changes (the build tsconfig compiles src only) — over (B) co-locating tests next to source, which would require build-config exclusions for test files and a home for test-only helpers/fixtures, with little practical gain since the package ships only dist. User decision: "go with a" — mirror the src structure inside test/, as a single verified-green commit (implementation pending).
