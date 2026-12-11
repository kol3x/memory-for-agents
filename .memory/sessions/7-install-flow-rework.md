---
session: 01a25ff9-f908-722a-98b2-e02199a554a6
name: install-flow-rework
index: 7
date: 2026-12-10T12:42:27.464Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.1
source_sha: f14820e5409a
---

Session goal: make installing the tool seamless for a new user. Distribution options (clone-only, npm publish, git-URL install, single binary, curl|sh) were compared; since the repo will be public from day 1, npm publish was chosen. Agreed core design: an npx-driven `--init` command that copies the tool into a user-level directory (matching the existing key-file convention), with the generated git hook pointing there instead of a dev checkout, so user repos stay untouched except hook config and memory artifacts. Ship a built `dist/` and drop tsx as a runtime dependency; the hook execs `node dist/cli.js`. The Node requirement stays (declared via engines for the node:sqlite floor). A Go/Rust rewrite was discussed — the planned CF Workers port is no longer being considered and a rewrite is viewed as cheap later (deterministic, checkable via parity runs) — but the decision was to stay in TypeScript for now and implement the install changes.

Implementation on branch `install-flow`: new init module (node version check, key prompt, self-install, hook install, registry, dry-run triage preview; uninstall with optional full purge), a HookTarget abstraction keeping dev-mode behavior unchanged, `--init`/`--uninstall` CLI flags, packaging updates (bin, files, engines, prepublishOnly build, build tsconfig), 17 new tests, minimal README. Verified: 128 tests pass, typecheck clean, live end-to-end run in an isolated home, clean npm pack dry-run.

Open items: confirm the Node 22.13 sqlite floor on a real install; package not yet on the registry (npx-from-git works meanwhile); optional tweaks (prompt despite env key, purge confirmation).

Final phase per user instruction: committing gradually in logical steps with the hook sentinel suppressed on intermediates so memory generation fires only after the last commit; the final commit was the last step.
