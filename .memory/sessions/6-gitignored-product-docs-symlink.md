---
session: 01a240ff-86df-72ce-8c26-773b920e05be
name: gitignored-product-docs-symlink
index: 6
date: 2026-12-04T12:20:17.759Z
agent: pi
model: z-ai/glm-5.3-flash
session_cost_usd: 0.01
source_sha: 3b68233c3227
---

The user asked to link a folder from a separate personal docs repo into this repo as a symlink, gitignored, to serve as the private location for product docs.

Work done:
- Created a `product-docs` symlink at the repo root pointing to the external docs folder, so the docs are browsable locally through the repo.
- Added a root-anchored `/product-docs` entry to `.gitignore` so only the link itself is ignored; git status confirms it's untracked.

Note recorded: the symlink only resolves on the user's machine — clones of the repo won't include it, which matches the intent of keeping these docs private.
