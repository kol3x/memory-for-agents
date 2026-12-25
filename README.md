# repo-memory

Local-first memory layer for AI coding agents (pi, opencode). Session summaries + one distilled repo-wide `repo.md`, auto-committed by a post-commit hook. Zero runtime services — markdown files, one LLM call per summary via OpenRouter (zero-data-retention providers only).

## Install

```sh
npm i -g repo-memory    # stable, discoverable, removable via npm
repo-memory init        # run once, inside any repo you want memory in
```

`init` checks Node, prompts for your OpenRouter key if none is stored, installs a `post-commit` hook in the current repo (pointing at the installed package), and prints a dry-run triage preview.

Requires Node `>=22.13` (LTS) or `>=23.4` (`node:sqlite`).

## What lands where

| Location | Contents | Committed? |
|---|---|---|
| `<repo>/.memory/sessions/` | one summary per session (frontmatter + body) | yes, by the hook |
| `<repo>/.memory/repo.md` | distilled rollup of all summaries | yes, by the hook |
| `<repo>/.memory/triage/decisions.tsv` | per-session keep/skip verdicts + `# installed:` cutoff marker | yes, by the hook |
| `<repo>/.githooks/post-commit` | generated hook script (local paths) | no (gitignored) |
| `<repo>/AGENTS.md` | managed block mirroring repo.md | yes, by the hook |
| `~/.repo-memory/openrouter.key` | stored key (0600) | never |
| `~/.repo-memory/model` | model override (plain text) | never |
| `~/.repo-memory/repos.tsv` | repos init has hooked | never |

`repo.md` is the single source of truth. Agents that read `AGENTS.md` get it inline in a managed block; Claude Code gets a one-line `CLAUDE.md` shim (`@.memory/repo.md`, created on request via `--agents claude`).

## Usage

```sh
repo-memory init [repo-path]              # setup (idempotent — re-run to upgrade)
repo-memory --triage <repo> [--all]       # deterministic keep/skip verdicts (LLM-free)
repo-memory --backfill <repo> [--all]     # summarize history; unchanged sessions skip free
repo-memory --hook [repo]                 # what the post-commit hook runs — also the
                                          #   manual idempotent catch-up
repo-memory --repo                        # repo-memory update only
repo-memory --sync-agents [--agents claude]
repo-memory --uninstall [repo-path] [--purge]   # remove hooks; --purge wipes ~/.repo-memory
```

## Key & model handling

No environment variables — the hook runs in shells where env vars can't be relied on.

- Key: `~/.repo-memory/openrouter.key` (0600, outside every repo). Store with `repo-memory --set-key` (hidden prompt; piped stdin works).
- Model: `~/.repo-memory/model` (optional plain text, e.g. `vendor/model-id`); default `z-ai/glm-5.3-flash`.

## Uninstall

```sh
repo-memory --uninstall             # remove hooks from all installed repos (do this first)
repo-memory --uninstall --purge     # also delete ~/.repo-memory (key + registry)
npm rm -g repo-memory               # remove the tool
```

## License

MIT — see [LICENSE](LICENSE).
