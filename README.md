# memory-for-agents

Local-first memory layer for AI coding agents (pi, opencode). Session summaries + one distilled repo-wide `repo.md`, auto-committed by a post-commit hook. Zero runtime services — markdown files, one LLM call per summary via OpenRouter (zero-data-retention providers only).

## Install

```sh
npm i -g memory-for-agents   # stable, discoverable, removable via npm
memory-for-agents init       # run once, inside any repo you want memory in
```

`init` checks Node, prompts for your OpenRouter key if none is stored, installs a `post-commit` hook in the current repo (pointing at the installed package), and prints a dry-run triage preview. Running it from an ephemeral `npx` cache works but is warned about — install globally so the hook's target path is stable.

Requires Node `>=22.13` (LTS) or `>=23.4` (`node:sqlite`).

## What lands where

| Location | Contents | Committed? |
|---|---|---|
| `<repo>/.memory/sessions/` | one summary per session (frontmatter + body) | yes, by the hook |
| `<repo>/.memory/repo.md` | distilled rollup of all summaries | yes, by the hook |
| `<repo>/.memory/triage/decisions.tsv` | per-session keep/skip verdicts + `# installed:` cutoff marker | yes, by the hook |
| `<repo>/.memory/debug/` | debug dumps (`--debug` runs) | no (gitignored) |
| `<repo>/.memory/inputs/` | shaped LLM inputs (`--debug` runs only) | no (gitignored) |
| `<repo>/.githooks/post-commit` | generated hook script (local paths) | no (gitignored) |
| `<repo>/AGENTS.md` | managed block mirroring repo.md | yes, by the hook |
| `~/.memory-for-agents/openrouter.key` | stored key (0600) | never |
| `~/.memory-for-agents/model` | model override (plain text) | never |
| `~/.memory-for-agents/repos.tsv` | repos init has hooked | never |

`repo.md` is the single source of truth. Agents that read `AGENTS.md` get it inline in a managed block; Claude Code gets a one-line `CLAUDE.md` shim (`@.memory/repo.md`, created on request via `--agents claude`).

## Usage

```sh
memory-for-agents init [repo-path]              # setup (idempotent — re-run to upgrade)
memory-for-agents --triage <repo> [--all]       # deterministic keep/skip verdicts (LLM-free)
memory-for-agents --backfill <repo> [--all]     # summarize history; unchanged sessions skip free
memory-for-agents --hook [repo]                 # what the post-commit hook runs — also the
                                                #   manual idempotent catch-up
memory-for-agents --repo                        # repo-memory update only
memory-for-agents --sync-agents [--agents claude]
memory-for-agents --uninstall [repo-path] [--purge]   # remove hooks; --purge wipes ~/.memory-for-agents
```

## Key & model handling

No environment variables — the hook runs in shells where env vars can't be relied on.

- Key: `~/.memory-for-agents/openrouter.key` (0600, outside every repo). Store with `memory-for-agents --set-key` (hidden prompt; piped stdin works).
- Model: `~/.memory-for-agents/model` (optional plain text, e.g. `vendor/model-id`); default `z-ai/glm-5.3-flash`.

## Uninstall

```sh
npm rm -g memory-for-agents              # remove the tool
memory-for-agents --uninstall            # remove hooks from all installed repos (do this first)
memory-for-agents --uninstall --purge    # also delete ~/.memory-for-agents (key + registry)
```
