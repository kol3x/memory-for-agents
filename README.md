# memory-for-agents

Local-first memory layer for AI coding agents (pi, opencode). Session summaries + one distilled repo-wide `repo.md`, auto-committed by a post-commit hook. Zero runtime services — markdown files, one LLM call per summary via OpenRouter (zero-data-retention providers only).

## Install

```sh
npx memory-for-agents init          # run once, inside any repo you want memory in
```

What it does: checks Node, prompts for your OpenRouter key if none is stored, copies the tool to `~/.memory-for-agents/tool`, installs a `post-commit` hook in the current repo, and prints a dry-run triage preview.

Requires Node `>=22.13` (LTS) or `>=23.4` (`node:sqlite`).

## What lands where

| Location | Contents | Committed? |
|---|---|---|
| `<repo>/.memory/sessions/` | one summary per session (frontmatter + body) | yes, by the hook |
| `<repo>/.memory/repo.md` | distilled rollup of all summaries | yes, by the hook |
| `<repo>/.memory/triage/decisions.tsv` | opaque per-session keep/skip verdicts | yes, by the hook |
| `<repo>/.memory/triage/manifest.md` | triage review snippets | no (gitignored) |
| `<repo>/.memory/inputs/` | shaped LLM inputs (transparency) | no (gitignored) |
| `<repo>/.githooks/post-commit` | generated hook script (local paths) | no (gitignored) |
| `~/.memory-for-agents/openrouter.key` | stored key (0600) | never |
| `~/.memory-for-agents/tool/` | installed copy of this tool | never |
| `~/.memory-for-agents/repos.tsv` | repos init has hooked | never |

## Usage

```sh
npx memory-for-agents init [repo-path]        # setup (idempotent — re-run to upgrade)
npx memory-for-agents --triage <repo>         # deterministic keep/skip verdicts (LLM-free)
npx memory-for-agents --backfill <repo> [--all] [--dry-run]   # summarize history
npx memory-for-agents --sync-agents [--agents claude,gemini]  # sync repo.md into agent entry files
npx memory-for-agents --uninstall [repo-path] [--purge]       # remove hooks; --purge wipes ~/.memory-for-agents
```

## Key handling

Resolution order: `OPENROUTER_API_KEY` env → `~/.memory-for-agents/openrouter.key` (0600). Store manually with `npm run key` (hidden prompt; piped stdin works). Model via `OPENROUTER_MODEL` (default `z-ai/glm-5.3-flash`).


## Uninstall

```sh
npx memory-for-agents --uninstall        # remove hooks from all installed repos
npx memory-for-agents --uninstall --purge  # also delete ~/.memory-for-agents (tool + key + registry)
```
