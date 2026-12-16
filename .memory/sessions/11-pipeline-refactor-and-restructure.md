---
session: 01a27efb-3589-73a5-8c69-29eefecf3826
name: pipeline-refactor-and-restructure
index: 11
date: 2026-12-16T13:12:02.186Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.09
source_sha: 60277d03d679
source_messages: 169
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
- Test split done: writer.test.ts extracted (markdown writer, indexing, `roundCostUp`), with a new test/helpers.ts containing an agent-agnostic transcript literal so pipeline/writer tests no longer touch the pi adapter; assertions updated to `agent: "test"`.
- Full restructure into cli/core/agents/triage/install/repo directories with import updates. Two package-root resolution sites (install/hook.ts, install/init.ts) needed a path fix after moving one level deeper; fixed and verified. dist/ was cleaned and rebuilt since tsc doesn't remove stale flat files. Tests (137/137) and build verified green.
- Strict tsconfig rules surfaced ~134 pre-existing typecheck errors (tests unaffected since vitest doesn't typecheck), dominated by `exactOptionalPropertyTypes` (optional props built with explicit `undefined`) and `noUncheckedIndexedAccess` (bare array index access); most mechanical, a few in backfill.ts needing real guards on `PromiseSettledResult` indexing.

User decision: "fix the errors surfaced by ts."

The assistant fixed all typecheck errors file by file (data interfaces getting `| undefined` on optional props, plus real guards where needed; one batch of repo.ts edits was rolled back and reapplied atomically). Typecheck went from 134 errors to 0 across src and tests. Final commit made after full test run and build confirmed no regressions — everything green.
