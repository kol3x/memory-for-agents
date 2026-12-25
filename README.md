# repo-memory

Local-first memory layer for your repository. Stores summaries of sessions behind changes on every commit automatically. These summaries are used to generate a more broad repo-level summary, that's also mirrored in AGENTS.md, so it automatically in the agent's context without toolcalls. Zero runtime services and dependencies. Summaries stored in markdown files. LLM works through OpenRouter with zero-data-retention providers only enabled.

For an example, you can take a look at this repo's .memory/sessions and .memory/repo.md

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


## Model handling

- Model: `~/.repo-memory/model` (optional plain text, e.g. `vendor/model-id`); default `z-ai/glm-5.3-flash`.

## Uninstall

```sh
repo-memory --uninstall             # remove hooks from all installed repos (do this first)
repo-memory --uninstall --purge     # also delete ~/.repo-memory (key + registry)
npm rm -g repo-memory               # remove the tool
```

## License

MIT — see [LICENSE](LICENSE).
