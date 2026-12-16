---
session: 01a27efb-3589-73a5-8c69-29eefecf3826
name: pipeline-refactor-and-restructure
index: 11
date: 2026-12-16T13:12:02.186Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.03
source_sha: 7c2c4e3e3cbe
source_messages: 75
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

Work completed per the plan:
- Strict tsconfig committed separately.
- Typed step names, comment fix, stub signature change, and cwd value check applied.
- Test split done: writer.test.ts extracted, transcript-literal fixtures replacing agent-specific parsing in pipeline/writer tests.
- Full restructure into cli/core/agents/triage/install/repo directories with import updates; tests and build verified green.

Remaining follow-up: ~135 pre-existing typecheck errors from the user's stricter ts rules (tests are unaffected since vitest doesn't typecheck); to be listed as a follow-up proposal.
