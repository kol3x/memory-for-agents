#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { parsePiSession } from "./agents/pi.js";
import { runPipeline } from "./core/pipeline.js";
import { updateRepoMemory } from "./repo/repo.js";
import { syncAgents } from "./agents/agents.js";
import { openRouterClient, type LlmClient } from "./core/summarizer.js";
import { resolveApiKey, storeKey, keyFilePath, readHidden, readStoredModel } from "./install/keys.js";
import { discoverSessions } from "./triage/discovery.js";
import { runTriage, loadDecisions, loadDecisionRows, mergeDecisions, renderDecisionRows, ensureInstallMarker, readInstallMarker } from "./triage/triage.js";
import { runBackfill, type BackfillRoute, type HistoryBake } from "./triage/backfill.js";
import type { DiscoveredSession } from "./triage/discovery.js";
import { runHook, type HookResult } from "./install/hook.js";
import { runInit, uninstallRepos, readRegistry, toolHomeDir } from "./install/init.js";
import { sessionName, slugify } from "./core/naming.js";
import {
  debugDir,
  debugFileName,
  findExistingSummary,
  nextIndex,
  roundCostUp,
  ensureGitignore,
  sourceFingerprint,
  stripFrontmatter,
  writeSummaryArtifacts,
} from "./core/writer.js";

/**
 * Usage:
 *   memory-for-agents <session.jsonl> [--debug] [--existing <summary-file>]
 *   memory-for-agents --repo
 *   memory-for-agents --sync-agents [--agents claude]
 *   memory-for-agents --triage <repo-path> [--all] [--dry-run]
 *   memory-for-agents --backfill <repo-path> [--all] [--concurrency N] [--limit N] [--decisions <file>]
 *   memory-for-agents --hook [repo-path] [--dry-run]    (what the post-commit hook runs;
 *                                                        also the manual idempotent catch-up)
 *   memory-for-agents --init [repo-path]                (first-time setup: key, hook, registry)
 *   memory-for-agents --uninstall [repo-path] [--purge] (remove the hook; --purge also wipes
 *                                                        ~/.memory-for-agents incl. the key)
 *   memory-for-agents --set-key [key]                   (store the key; bare --set-key gives
 *                                                        a hidden prompt — key never in shell
 *                                                        history; piped stdin also works)
 *
 * Key: ~/.memory-for-agents/openrouter.key (0600) — no env fallback; the hook
 * runs in shells where env vars can't be relied on. Model: optional
 * ~/.memory-for-agents/model, default z-ai/glm-5.3-flash.
 * Required for summarizing modes; --sync-agents / --dry-run are LLM-free.
 */

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  let debug = false;
  let existing: string | undefined;
  let repo = false;
  let syncAgentsFlag = false;
  let triage = false;
  let backfill = false;
  let dryRun = false;
  let concurrency: number | undefined;
  let limit: number | undefined;
  let decisions: string | undefined;
  let all = false;
  let hook = false;
  let init = false;
  let uninstall = false;
  let purge = false;
  let setKey: string | undefined;
  let agents: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--debug") debug = true;
    else if (a === "--existing") existing = argv[++i];
    else if (a === "--repo") repo = true;
    else if (a === "--sync-agents") syncAgentsFlag = true;
    else if (a === "--triage") triage = true;
    else if (a === "--backfill") backfill = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--concurrency") concurrency = Number(argv[++i]);
    else if (a === "--limit") limit = Number(argv[++i]);
    else if (a === "--decisions") decisions = argv[++i];
    else if (a === "--all") all = true;
    else if (a === "--hook") hook = true;
    else if (a === "--init") init = true;
    else if (a === "--uninstall") uninstall = true;
    else if (a === "--purge") purge = true;
    else if (a === "--set-key") setKey = argv[++i] ?? "";
    else if (a === "--agents") agents = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a !== undefined) positional.push(a);
  }
  return { positional, debug, existing, repo, syncAgentsFlag, triage, backfill, dryRun, concurrency, limit, decisions, all, hook, init, uninstall, purge, setKey, agents };
}

/** The package bin name, as users invoke it. */
function binName(): string {
  return "memory-for-agents";
}

function reportGitignore(state: "created" | "updated" | "unchanged") {
  if (state !== "unchanged") console.log(`.gitignore ${state} (local-artifacts block)`);
}

function reportSync(cwd: string, agents: string[]) {
  const sync = syncAgents(cwd, agents);
  if (!sync) {
    console.log("no repo memory yet — agent entry points not synced");
    return;
  }
  if (sync.agentsMd !== "unchanged") console.log(`AGENTS.md ${sync.agentsMd} (memory block)`);
  if (sync.shimsCreated.length) console.log(`shims created: ${sync.shimsCreated.join(", ")}`);
  if (sync.shimsRefreshed.length) console.log(`shims refreshed: ${sync.shimsRefreshed.join(", ")}`);
  if (sync.shimsSkipped.length)
    console.log(`shims skipped (user-owned): ${sync.shimsSkipped.join(", ")}`);
}

/** hook outcome for a terminal — short, and never an error exit (the commit already landed) */
function reportHook(r: HookResult) {
  if (r.skipped) return console.log(`memory: skipped (${r.skipped})`);
  for (const s of r.summarized) console.log(`✓ ${s.index}-${s.name}`);
  for (const f of r.failed) console.error(`✗ ${f.session.slice(0, 8)}…: ${f.error}`);
  if (r.commitSha) console.log(`memory commit ${r.commitSha}: ${r.committed.join(", ")}`);
  for (const w of r.withheld) console.error(`memory: ${w} withheld — your edits are in the same file, commit it yourself`);
  for (const n of r.notes) console.log(`memory: ${n}`);
}

/** one chained repo-memory update after summaries are written; non-fatal.
 *  `history` carries the per-session historical entries from a backfill run. */
async function chainRepoMemory(
  cwd: string,
  llm: LlmClient,
  agents: string[],
  history?: HistoryBake,
) {
  try {
    const repoResult = await updateRepoMemory({
      cwd,
      llm,
      history: history ? { entries: history.entries } : undefined,
    });
    if (repoResult) {
      console.log(
        `repo memory updated (sessions: ${repoResult.included.map((s) => s.index).join(", ")}` +
          (repoResult.dropped.length ? `; dropped: ${repoResult.dropped.join(", ")}` : "") +
          (repoResult.historyBaked ? "; history baked" : "") +
          ")",
    );
    }
    // agent entry points follow the repo memory (managed block + existing
    // shims); shim creation stays on demand via --agents
    reportSync(cwd, agents);
  } catch (err) {
    console.error(`repo memory update failed: ${err instanceof Error ? err.message : err}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sessionPath = args.positional[0];

  // --set-key: store the key owner-only in the user's home, never in a repo.
  // Bare `--set-key` prompts hidden — the key never lands in shell history
  if (args.setKey !== undefined) {
    const value = args.setKey || (await readHidden());
    if (!value) {
      console.error("no key given");
      process.exit(1);
    }
    storeKey(value);
    console.log(`key stored at ${keyFilePath()} (0600, outside every repo)`);
    return;
  }

  // --init: seamless first-time setup in a repo — LLM-free (key prompt aside)
  if (args.init) {
    const repoPath = args.positional[0] ?? process.cwd();
    try {
      await runInit({ repoPath });
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    }
    return;
  }

  // --uninstall [--purge]: remove the hook from registry repos — LLM-free
  if (args.uninstall || args.purge) {
    const extra = args.positional[0];
    const repoPaths = extra ? [extra, ...readRegistry()] : readRegistry();
    if (repoPaths.length === 0) {
      console.log("no installed repos in the registry — nothing to uninstall");
    } else {
      const result = uninstallRepos(repoPaths);
      for (const r of result.unhooked) console.log(`hooksPath removed: ${r}`);
      for (const r of result.scriptsRemoved) console.log(`hook script removed: ${r}`);
      for (const r of result.pruned) console.log(`pruned (repo gone): ${r}`);
    }
    if (args.purge) {
      rmSync(toolHomeDir(), { recursive: true, force: true });
      console.log(`purged ${toolHomeDir()} (registry, key)`);
    }
    return;
  }

  // --sync-agents is LLM-free: pure file transformation
  if (args.syncAgentsFlag) {
    reportSync(process.cwd(), args.agents);
    return;
  }

  // --hook: what the post-commit hook runs. Never exits non-zero — the
  // commit it follows already landed
  if (args.hook) {
    const repoPath = args.positional[0] ?? process.cwd();
    const apiKey = resolveApiKey();
    const llm = apiKey
      ? openRouterClient({ apiKey, model: readStoredModel() })
      : undefined;
    try {
      const r = await runHook(repoPath, { llm, dryRun: args.dryRun, agents: args.agents, log: console.log });
      reportHook(r);
    } catch (err) {
      console.error(`memory: ${err instanceof Error ? err.message : err}`);
    }
    return;
  }

  // --triage: triage a repo's historical sessions — deterministic, no LLM
  if (args.triage) {
    const repoPath = sessionPath ?? process.cwd();
    const sessions = discoverSessions(repoPath);
    console.log(`discovered ${sessions.length} sessions in ${repoPath}`);
    // dry run writes nothing — an absent marker is previewed at now
    const existingMarker = readInstallMarker(repoPath);
    const marker =
      existingMarker !== null
        ? { ts: existingMarker, created: false }
        : args.dryRun
          ? { ts: Date.now(), created: false }
          : ensureInstallMarker(repoPath);
    if (marker.created)
      console.log(
        `install marker written (${new Date(marker.ts).toISOString().slice(0, 10)}) — sessions ending before it default to skip`,
      );
    const result = runTriage(sessions, repoPath, args.all ? {} : { installCutoffMs: marker.ts });
    const { stats } = result;
    const predates = result.scorecards.filter((c) => c.reason.startsWith("predates install"));
    const repoOnly = predates.filter((c) => c.verdict === "keep").length;
    const skippedHistory = predates.length - repoOnly;
    console.log(
      `total: ${stats.total}  keep: ${stats.keep}  skip: ${stats.skip}` +
        (predates.length > 0 && !args.all
          ? `  (history: ${repoOnly} repo-memory-only, ${skippedHistory} skipped — rerun with --all for full summaries)`
          : ""),
    );
    if (!args.dryRun) {
      const dir = join(repoPath, ".memory", "triage");
      mkdirSync(dir, { recursive: true });
      // machine verdicts, with pinned (manual) rows carried over verbatim;
      // the install-marker header line is preserved
      const decisionsFile = join(dir, "decisions.tsv");
      const installed = readInstallMarker(repoPath);
      writeFileSync(
        decisionsFile,
        renderDecisionRows(mergeDecisions(result.scorecards, loadDecisionRows(decisionsFile)), installed ?? undefined),
      );
      reportGitignore(ensureGitignore(repoPath));
      console.log(`${dir}/decisions.tsv  (committable verdicts)`);
    }
    return;
  }

  // --backfill: summarize sessions triage marked keep, then one repo update
  if (args.backfill) {
    const repoPath = sessionPath ?? process.cwd();
    const apiKey = resolveApiKey();
    if (!apiKey) {
      console.error(`no API key stored — run \`${binName()} --set-key\``);
      process.exit(1);
    }
    const llm = openRouterClient({ apiKey, model: readStoredModel() });
    const decisionsFile =
      args.decisions ?? join(repoPath, ".memory", "triage", "decisions.tsv");
    ensureInstallMarker(repoPath);
    const discovered = discoverSessions(repoPath);
    if (args.all) {
      // explicit opt-in: re-triage without the install cutoff so historical
      // sessions get real heuristic verdicts; the ledger refreshes in place
      // (pinned manual rows survive; the next hook run bakes the cutoff back)
      const allTriage = runTriage(discovered, repoPath);
      const rows = mergeDecisions(allTriage.scorecards, loadDecisionRows(decisionsFile));
      mkdirSync(dirname(decisionsFile), { recursive: true });
      writeFileSync(decisionsFile, renderDecisionRows(rows));
      console.log(
        `--all: re-triaged without install cutoff — keep: ${allTriage.stats.keep}  skip: ${allTriage.stats.skip}`,
      );
    }
    const decisions = loadDecisions(decisionsFile);
    const rows = loadDecisionRows(decisionsFile);
    const rowByKey = new Map(rows.map((r) => [r.key, r]));
    // routing: pre-install keeps feed the repo memory only (ephemeral bake,
    // nothing stored per-session) unless the user pinned them manually or
    // asked for --all; everything else gets a full committed summary
    const route = (s: DiscoveredSession): BackfillRoute => {
      if (args.all) return "summary";
      const row = rowByKey.get(`${s.agent}:${s.sessionId}`);
      if (row?.manual) return "summary";
      if (row && !row.manual && row.verdict === "keep" && row.reason === "predates install (repo memory only)")
        return "history";
      return "summary";
    };
    const sessions = discovered.filter((s) => {
      const v = decisions.get(`${s.agent}:${s.sessionId}`);
      if (v === "keep") return true;
      if (v === undefined)
        console.error(`no triage verdict for ${s.ref.slice(0, 60)}… — skipping`);
      return false;
    });
    console.log(
      `backfilling ${sessions.length} keep sessions` +
        (args.limit ? ` (limit ${args.limit})` : ""),
    );
    reportGitignore(ensureGitignore(repoPath));
    const result = await runBackfill(sessions, repoPath, {
      llm,
      concurrency: args.concurrency ?? 5,
      limit: args.limit,
      route,
      onResult: (o) => {
        if (o.status === "summarized")
          console.log(`✓ ${o.index}-${o.name}`);
        else if (o.status === "failed")
          console.error(`✗ ${o.session.ref.slice(0, 60)}: ${o.error}`);
      },
    });
    console.log(
      `summarized: ${result.summarized}  baked into repo memory: ${result.historyCount}  unchanged since last bake: ${result.historyUnchanged}  already had summaries: ${result.skippedExisting}  failed: ${result.failed}  backfill LLM cost: $${result.llmCostUsd.toFixed(4)}`,
    );
    if (result.history)
      console.log(
        `history: ${result.historyCount} session(s) digested ephemerally — merged into repo.md, no summary files stored`,
      );
    if (result.failed > 0)
      console.error("rerun --backfill to retry failed sessions (existing summaries are skipped)");
    if (!args.all) {
      const predates = rows.filter((r) => r.reason.startsWith("predates install"));
      const skippedHistory = predates.filter((r) => r.verdict === "skip").length;
      if (skippedHistory > 0)
        console.log(
          `history: ${skippedHistory} pre-install session(s) skipped as low-value — rerun with --all to include all history`,
        );
    }

    await chainRepoMemory(repoPath, llm, args.agents, result.history);
    return;
  }

  const apiKey = resolveApiKey();
  if (!apiKey) {
    console.error(`no API key stored — run \`${binName()} --set-key\``);
    process.exit(1);
  }
  const llm = openRouterClient({ apiKey, model: readStoredModel() });

  if (args.repo) {
    const result = await updateRepoMemory({ cwd: process.cwd(), llm });
    if (result) {
      console.log(`incorporated sessions: ${result.included.map((s) => s.index).join(", ")}`);
      if (result.dropped.length) console.log(`dropped sessions: ${result.dropped.join(", ")}`);
      console.log(".memory/repo.md");
    } else {
      console.log("repo memory already up to date");
    }
    reportSync(process.cwd(), args.agents);
    return;
  }

  if (!sessionPath) {
    console.error(
      `usage: ${binName()} <session.jsonl> [--debug] [--existing <file>] | --init [repo] | --repo | --sync-agents [--agents claude] | --triage <repo> | --backfill <repo> | --uninstall`,
    );
    process.exit(1);
  }

  const jsonl = readFileSync(sessionPath, "utf-8");
  const transcript = parsePiSession(jsonl);
  if (!transcript.sessionId) {
    console.error("not a pi session file (no session header found)");
    process.exit(1);
  }

  let existingSummary: string | undefined;
  if (args.existing) existingSummary = stripFrontmatter(readFileSync(args.existing, "utf-8"));

  const result = await runPipeline(transcript, { llm, existingSummary, debug: args.debug });

  const cwd = transcript.cwd ?? process.cwd();

  if (args.debug) {
    const dir = debugDir(cwd, result.sessionId);
    mkdirSync(dir, { recursive: true });
    for (const [i, step] of result.steps.entries()) {
      writeFileSync(`${dir}/${debugFileName(i, step.name)}`, step.content);
    }
    console.error(`debug artifacts: ${dir}/`);
  }

  // reuse index+name if this session already has a summary; else allocate next index
  const existing = findExistingSummary(cwd, result.sessionId);
  const name =
    existing?.name ??
    (result.name ? slugify(result.name) : sessionName(transcript));
  const index = existing?.index ?? nextIndex(cwd);
  const spend = transcript.spend;

  const written = writeSummaryArtifacts(cwd, {
    sessionId: result.sessionId,
    name,
    index,
    date: transcript.startedAt,
    agent: transcript.agent,
    model: transcript.model,
    sessionCostUsd: spend ? roundCostUp(spend.costUsd) : 0,
    input: result.input,
    summary: result.summary,
    sourceSha: sourceFingerprint(transcript),
    sourceMessages: transcript.messages.length,
    debug: args.debug,
  });
  reportGitignore(written.gitignore);
  console.log(written.file);
  if (written.inputFile) console.log(written.inputFile);

  // keep the repo memory current on every session update — re-incorporates
  // this (and any other changed) session summary. Non-fatal on failure.
  await chainRepoMemory(cwd, llm, args.agents);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
