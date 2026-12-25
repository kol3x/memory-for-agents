---
session: 01a2ad57-b5b2-7412-8dd4-3746c5429181
name: scoped-npm-package-rename
index: 15
date: 2026-12-25T13:15:36.242Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.01
source_sha: 7ef3d9b799fa
source_messages: 37
---

npm rejected publishing unscoped `repo-memory` with a 403 (name too similar to the existing `repomemory` package) and suggested a scoped alternative; the decision was made to rename the package to the npm-suggested scoped name under the author's npm scope. Changes were made and committed in a fresh branch: `package.json` name updated plus `publishConfig` with `"access": "public"` so plain `npm publish` works without the flag; README install/uninstall commands updated; user-facing strings updated in init (npx-cache warning text) and hook (missing-dist error message and the generated hook's reinstall hint). Deliberately unchanged: the `repo-memory` bin name (all CLI usage and docs stay valid), the `~/.repo-memory` config dir, hook script content and managed-block markers, and the existing GitHub repo name. Typecheck and 135 tests pass. Not yet published — next step is `npm publish`, optionally with `--dry-run` first to sanity-check the tarball.
