---
session: 01a27efb-3589-73a5-8c69-29eefecf3826
name: pipeline-refactor-and-restructure
index: 11
date: 2026-12-16T13:12:02.186Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.1
source_sha: fddafd7ca089
source_messages: 181
---

The user reviewed the codebase (pipeline.ts, pipeline.test.ts, types.ts) and gave detailed feedback: surface dead code in CI like tests; question whether tests should cover all supported agents or abstract them (only "pi" is mocked); confusing `stubLlm` signature taking a "user" object with a nested "user" field; misleading comment about the transcript never leaving the machine (nothing does I/O anyway); prefer `?.content` over `!` in a debug-mode test; assert the actual cwd value rather than just the "cwd:" key; drop a "rounds costs" unit test as too unit-testy; questioned index-test placement in pipeline.test.ts; `pipelineStep.name` should be a limited union, not a string; add stricter TypeScript rules; divide non-interacting parts into separate file-structure areas.

User decisions: proceed with all remaining steps ("go"); skip knip since stricter ts rules already surfaced unused variables; fix the ~134 typecheck errors those rules surfaced (tests were unaffected since vitest doesn't typecheck); mirror the src structure inside test/ ("go with a").

Work completed:
- Strict tsconfig committed separately. Typed `PipelineStepName` union (`"transcript" | "input" | "prompt" | "llm-response" | "name"`), comment fix, stub signature change, cwd value check applied.
- Test split: writer.test.ts extracted (markdown writer, indexing, `roundCostUp`) with an agent-agnostic transcript literal in shared helpers, so pipeline/writer tests no longer touch the pi adapter; assertions updated to `agent: "test"`.
- Full src restructure into cli/core/agents/triage/install/repo directories. Two package-root resolution sites needed a path fix after moving one level deeper; dist/ cleaned and rebuilt since tsc leaves stale flat files; 137/137 tests and build verified green.
- All 134 errors fixed in a single commit (net −29 lines); typecheck now 0 across src and tests. Optional props on data interfaces carry explicit `| undefined` (the `exactOptionalPropertyTypes` bulk); real guards where invariants allow — `entries()` iteration (backfill.ts), fallback defaults, defined-only positionals; commented non-null assertions only where presence is guaranteed. The stricter flags also exposed genuine dead code, removed in the same pass: unused interfaces and a helper in the opencode adapter, an unread `renderDecisions` param in triage.ts, an unused constant in input.ts, and unused test imports.
- test/ now mirrors src/ 1:1, done as a single verified-green commit: core/, agents/, triage/, install/, repo/ subdirectories with matching test files (e.g. src/core/pipeline.ts ↔ test/core/pipeline.test.ts), plus shared test/helpers.ts and test/fixtures/ (agent-agnostic transcript literal + pi fixture). Import paths updated; no build-config changes (the build tsconfig compiles src only). Typecheck 0, 137/137 tests pass.
