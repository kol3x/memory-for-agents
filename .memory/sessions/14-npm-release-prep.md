---
session: 01a2ace7-2e7a-7412-8dd4-37444d6d5931
name: npm-release-prep
index: 14
date: 2026-12-25T11:12:41.594Z
agent: pi
model: z-ai/glm-5.3-flash, gemma4:e4b, z-ai/glm-5.4
session_cost_usd: 0.1
source_sha: 07f8af3354ac
source_messages: 104
---

- **Release-prep commits pushed to main** (user confirmed). Includes the rename, MIT license, README updates, and the `.gitignore` legacy-marker migration.
- **Changelog approach reversed to releases-only.** After the user questioned why the changelog was committed, they chose to drop it: the `CHANGELOG.md` commit was removed via rebase (history was unpushed, so the rewrite was clean; interleaved memory commits replayed). The v0.1.0 release notes survive in a scratch file outside the repo, with both user-directed fixes included (verified Node 22.13.0 floor; corrected upgrade wording). Notes remain grounded-only; internal details omitted; known-limitations bullets double as candidate first issues.
- **Release creation attempted and blocked by token scope.** The session's fine-grained token has read-only Contents access, so creating the `v0.1.0` release/tag failed with HTTP 403. Two paths were presented, awaiting user choice: widen the token to Contents read/write (which would let any session sharing it push tags/releases), or create the release manually via the web UI using the scratch notes file — the least-privileged route for a one-off.
- **Publishing still deferred by the user** ("I'll figure out publishing later"). Constraint stands: no `npm login` on this machine; mechanism (GitHub Actions workflow with an npm token secret, or publishing from another trusted machine) undecided. The CI publish workflow would use a dedicated npm token secret, so it wouldn't need the widened PAT.
- **Node 22 floor verified in a disposable sandbox** (no Docker available; official Node tarball in a sandbox, zero footprint on this system): `node:sqlite` loads unflagged on exactly 22.13.0, typecheck passes, 135/135 tests pass, packed tarball global-installs cleanly with no EBADENGINE, installed bin runs end-to-end. `engines` confirmed at its exact lower bound; smoke-test item closed.
- **Pending:** user picks the release-creation path (widen token vs. web UI). This repo's own hook still points at the dev checkout, so re-running init after a global install remains a pending item. The disposable verification sandbox is still on disk, deletable at will.
