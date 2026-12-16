import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { LlmClient } from "../core/summarizer.js";
import { discoverSessions, type DiscoveredSession } from "../triage/discovery.js";
import {
  runTriage,
  mergeDecisions,
  loadDecisionRows,
  renderDecisionRows,
  ensureInstallMarker,
  readInstallMarker,
  type DecisionRow,
} from "../triage/triage.js";
import { summarizeSession } from "../triage/backfill.js";
import { updateRepoMemory, repoMemoryPath, readRepoMemory } from "../repo/repo.js";
import { syncAgents, stripBlock, AGENT_SHIMS, type SyncAgentsResult } from "../agents/agents.js";
import {
  ensureGitignore,
  findExistingSummary,
  sessionsDir,
  sourceFingerprint,
  stripGitignoreBlock,
} from "../core/writer.js";

/**
 * Post-commit memory update — the automation seam. A git hook is the one
 * integration point every agent shares: whatever made the commit (the agent
 * that did the work, a committer-only session, a human at a terminal), the
 * same deterministic steps run afterwards.
 *
 *   re-triage this repo's sessions   (no LLM; verdicts may flip as edits land;
 *                                     sessions predating the install marker skip)
 *   summarize keep ∧ stale sessions  (stale = summary fingerprint ≠ transcript)
 *   retract manual skips             (pinned manual skip + existing summary → delete;
 *                                     the repo update drops its content and cost)
 *   repo memory + agent entry points (chained, as in every other mode)
 *   commit what the tool wrote       (and only that)
 *
 * Guards:
 *   - the hook's own commits carry MEMORY_FOR_AGENTS_HOOK in their env; the
 *     hook script and this module both exit on it (no recursion)
 *   - rebase / cherry-pick in progress: nothing is committed on a mid-operation HEAD
 *   - mixed-ownership files (AGENTS.md, .gitignore) are staged only when the
 *     change outside the tool's block is nil vs HEAD — user edits in the same
 *     file are never swept into a memory commit
 *   - failures are warnings: the commit already landed; the next commit (or
 *     a manual `memory-for-agents --hook`) catches up
 *
 * No key (env or the tool's stored keyfile — see keys.ts) → the decisions
 * ledger still refreshes; nothing is summarized or committed.
 */

/** Env marker set on the hook's own commits. */
export const HOOK_SENTINEL = "MEMORY_FOR_AGENTS_HOOK";

/** Trailer on every memory commit (readable fallback to the sentinel). */
export const MEMORY_TRAILER = "Memory-Update: post-commit";

export interface HookOptions {
  /** absent → no summarizing, no commit (decisions ledger still refreshes) */
  llm?: LlmClient | undefined;
  /** override session discovery (tests) */
  sessions?: DiscoveredSession[];
  /** plan only — write nothing */
  dryRun?: boolean;
  /** agents allowed to get new shims (none by default, as in other modes) */
  agents?: string[];
  log?: (line: string) => void;
}

export interface HookResult {
  /** why the hook did nothing (own commit, rebase in progress, not a repo) */
  skipped?: string;
  /** the decisions ledger after this run (machine verdicts + pinned rows) */
  rows: DecisionRow[];
  /** keep verdicts whose summary is missing or out of date */
  stale: DiscoveredSession[];
  summarized: { index: number; name: string }[];
  /** existing summaries deleted because their session is now a pinned manual skip */
  retracted: { index: number; name: string }[];
  failed: { session: string; error: string }[];
  /** tool-owned files written this run and committed, repo-relative */
  committed: string[];
  commitSha?: string;
  /** tool-written files withheld from the commit (user edits in the same file) */
  withheld: string[];
  notes: string[];
}

// ---------------------------------------------------------------------------
// git helpers
// ---------------------------------------------------------------------------

/**
 * True when repo.md's ledger lists session indexes whose summary file is
 * gone — a pending drop (a manual-skip retraction, or any run killed before
 * the repo update). Detected from the ledger itself so a follow-up run
 * catches up even when this run's own retraction list is empty.
 */
function hasPendingDrop(repoPath: string): boolean {
  const mem = readRepoMemory(repoPath);
  if (!mem || mem.sessions.size === 0) return false;
  const dir = sessionsDir(repoPath);
  const files = existsSync(dir) ? readdirSync(dir) : [];
  for (const index of mem.sessions.keys()) {
    if (!files.some((f) => f.startsWith(`${index}-`) && f.endsWith(".md"))) return true;
  }
  return false;
}

/** vars that would point the hook's own commit at git's temporary index */
const GIT_PLUMBING =
  /^GIT_(INDEX_FILE|PREFIX|DIR|WORK_TREE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH)$/;

export function git(
  repoPath: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; allowFail?: boolean } = {},
): string {
  const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
  for (const k of Object.keys(env)) if (GIT_PLUMBING.test(k)) delete env[k];
  try {
    return execFileSync("git", ["-C", repoPath, ...args], {
      encoding: "utf-8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch (err) {
    if (opts.allowFail) return "";
    throw new Error(
      `git ${args.join(" ")}: ${err instanceof Error ? err.message.split("\n").slice(-3).join(" ") : err}`,
    );
  }
}

/** File content at HEAD; null when the path is not tracked at HEAD. */
function headContent(repoPath: string, path: string): string | null {
  const out = git(repoPath, ["show", `HEAD:${path}`], { allowFail: true });
  return out === "" ? null : out;
}

function rebaseInProgress(repoPath: string): boolean {
  for (const marker of ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"]) {
    const p = git(repoPath, ["rev-parse", "--git-path", marker], { allowFail: true });
    if (!p) continue;
    if (existsSync(isAbsolute(p) ? p : join(repoPath, p))) return true;
  }
  return false;
}

/**
 * A mixed-ownership file is safe to stage when everything outside the tool's
 * managed block equals HEAD — or, for a new file, when it consists solely of
 * the block. Anything else means the user has edits in flight in the same
 * file; those must not ride into a memory commit.
 */
export function blockOnlyChange(
  repoPath: string,
  path: string,
  strip: (content: string) => string,
): boolean {
  let wt: string | null;
  try {
    wt = readFileSync(join(repoPath, path), "utf-8");
  } catch {
    return false;
  }
  const head = headContent(repoPath, path);
  if (head === null) return strip(wt).trim() === "";
  return strip(head) === strip(wt);
}

/** staged, unstaged or untracked changes for one path */
function isDirty(repoPath: string, path: string): boolean {
  return git(repoPath, ["status", "--porcelain", "--untracked-files=all", "--", path]) !== "";
}

/** dirty or untracked files under the given tool-owned paths, repo-relative */
function dirtyUnder(repoPath: string, ...scopes: string[]): string[] {
  const out = git(repoPath, ["status", "--porcelain", "--untracked-files=all", "--", ...scopes]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3).trim().replace(/^"|"$/g, ""))
    .filter((p) => !p.startsWith(".."));
}

/** Stage exactly the given repo-relative paths and commit them. The
 * sentinel in the environment makes the post-commit hook this triggers a
 * no-op; the trailer marks the commit for humans. Other staged or dirty
 * state is left untouched. Returns the short sha. */
export function commitMemory(repoPath: string, paths: string[], subject: string): string {
  const list = [...new Set(paths.map((p) => relative(repoPath, join(repoPath, p))))].filter(
    (p) => p && !p.startsWith(".."),
  );
  if (list.length === 0) throw new Error("nothing to commit");
  git(repoPath, ["add", "--", ...list]);
  git(
    repoPath,
    ["commit", "--only", "-m", subject, "-m", MEMORY_TRAILER, "--", ...list],
    { env: { [HOOK_SENTINEL]: "1" } },
  );
  return git(repoPath, ["rev-parse", "--short", "HEAD"]);
}

// ---------------------------------------------------------------------------
// Hook installation
// ---------------------------------------------------------------------------

export const HOOK_DIR = ".githooks";
export const HOOK_FILE = "post-commit";

/** Absolute path of the tool's own checkout (this module's parent). */
export function toolDir(): string {
  return fileURLToPath(new URL("../..", import.meta.url));
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** What the generated hook execs. */
export interface HookTarget {
  node: string;
  entry: string;
}

/**
 * Universal target: the compiled dist of the package the CLI is running from.
 * Works identically for a global npm install, a dev checkout (after a build)
 * or any other install location — the hook keeps working wherever the tool
 * actually lives. A bare `npx` run is ephemeral (cache is pruned); init warns.
 */
export function resolveTarget(toolDirPath = toolDir()): HookTarget {
  return { node: process.execPath, entry: join(toolDirPath, "dist", "cli.js") };
}

/** The hook script, with the tool's runtime baked in. */
export function renderHookScript(target: HookTarget = resolveTarget()): string {
  const cmd = [target.node, target.entry].map(shQuote).join(" ");
  return [
    "#!/bin/sh",
    "# memory-for-agents post-commit hook — generated, do not edit (reinstall: `npx memory-for-agents init`).",
    "# Re-triages this repo's agent sessions and commits fresh memory after every commit.",
    "# Skipped: this hook's own commits (sentinel) and in-progress rebase/cherry-pick.",
    `[ -n "$${HOOK_SENTINEL}" ] && exit 0`,
    `exec ${cmd} --hook`,
    "",
  ].join("\n");
}

export interface HookInstall {
  hook: "created" | "updated" | "unchanged";
  /** core.hooksPath in the repo's local config */
  hooksPath: "set" | "updated" | "unchanged";
  /** install marker written on first setup (starts the history cutoff) */
  installMarker: "created" | "existing";
}

/**
 * Install the post-commit hook into a repo and point core.hooksPath at it
 * (repo-local config, reversible). Idempotent; a hand-edited script is
 * replaced — it is tool-owned, like the managed blocks.
 */
export function installHook(repoPath: string, target: HookTarget = resolveTarget()): HookInstall {
  if (!existsSync(target.entry))
    throw new Error(`no compiled dist at ${target.entry} — build the package first (\`npm run build\` in a checkout, or install it: npm i -g memory-for-agents)`);
  const marker = ensureInstallMarker(repoPath);
  const dir = join(repoPath, HOOK_DIR);
  const file = join(dir, HOOK_FILE);
  const script = renderHookScript(target);
  mkdirSync(dir, { recursive: true });
  const existed = existsSync(file);
  const hook: HookInstall["hook"] = !existed ? "created" : readFileSync(file, "utf-8") === script ? "unchanged" : "updated";
  if (hook !== "unchanged") writeFileSync(file, script);
  chmodSync(file, 0o755);
  // the script embeds local machine paths — always a local artifact
  ensureGitignore(repoPath);

  const current = git(repoPath, ["config", "--get", "core.hooksPath"], { allowFail: true });
  if (current === HOOK_DIR) return { hook, hooksPath: "unchanged", installMarker: marker.created ? "created" : "existing" };
  git(repoPath, ["config", "core.hooksPath", HOOK_DIR]);
  return { hook, hooksPath: current ? "updated" : "set", installMarker: marker.created ? "created" : "existing" };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** The decisions ledger lives with the rest of the repo's memory. */
export function decisionsPath(repoPath: string): string {
  return join(repoPath, ".memory", "triage", "decisions.tsv");
}

/** Agent entry-point files the sync actually rewrote this run. */
function syncedFiles(sync: SyncAgentsResult): string[] {
  const files: string[] = [];
  if (sync.agentsMd !== "unchanged") files.push("AGENTS.md");
  for (const id of [...sync.shimsCreated, ...sync.shimsRefreshed]) {
    const shim = AGENT_SHIMS.find((s) => s.id === id);
    if (shim) files.push(shim.file);
  }
  return files;
}

export async function runHook(repoPath: string, opts: HookOptions = {}): Promise<HookResult> {
  const log = opts.log ?? (() => {});
  const result: HookResult = {
    rows: [],
    stale: [],
    summarized: [],
    retracted: [],
    failed: [],
    committed: [],
    withheld: [],
    notes: [],
  };
  const rel = (p: string) => relative(repoPath, p);

  // guards
  if (process.env[HOOK_SENTINEL]) return { ...result, skipped: "memory commit in progress" };
  if (!existsSync(join(repoPath, ".git"))) return { ...result, skipped: "not a git repository" };
  if (rebaseInProgress(repoPath)) return { ...result, skipped: "rebase or cherry-pick in progress" };

  // 1. deterministic triage; pinned (manual) rows win over machine verdicts.
  // Sessions ending before the install marker default to skip — the hook
  // never digs up history the tool wasn't around for. The marker is created
  // on first touch (never in a dry run, never for a sessionless repo —
  // those stay silent no-ops); a dry run just previews the cutoff at now.
  const sessions = opts.sessions ?? discoverSessions(repoPath);
  const decisionsFile = decisionsPath(repoPath);
  // decisions.tsv content before the marker write — a freshly written header
  // line must count as a change even when the verdict rows themselves didn't
  const decisionsBefore = existsSync(decisionsFile) ? readFileSync(decisionsFile, "utf-8") : "";
  const existingMarker = readInstallMarker(repoPath);
  const marker =
    existingMarker !== null
      ? { ts: existingMarker, created: false }
      : opts.dryRun || sessions.length === 0
        ? { ts: Date.now(), created: false }
        : ensureInstallMarker(repoPath);
  if (marker.created)
    result.notes.push(
      `install marker written (${new Date(marker.ts).toISOString().slice(0, 10)}) — sessions ending before it default to skip (--all to include history)`,
    );
  const triage = runTriage(sessions, repoPath, { installCutoffMs: marker.ts });
  result.rows = mergeDecisions(triage.scorecards, loadDecisionRows(decisionsPath(repoPath)));

  // 2. keep ∧ stale — the work session, not the committing session.
  // Pre-install keeps marked "repo memory only" are excluded: their ephemeral
  // digests are baked by --backfill, not per-commit (they have no summary
  // file to go stale, and the hook must not create one). Manual keeps keep
  // their own reason and are always summarized.
  const keep = new Set(
    result.rows
      .filter((r) => r.verdict === "keep" && !r.reason.startsWith("predates install (repo memory only)"))
      .map((r) => r.key),
  );
  result.stale = sessions.filter((s) => {
    if (!keep.has(`${s.agent}:${s.sessionId}`)) return false;
    const existing = findExistingSummary(repoPath, s.sessionId);
    return existing?.sourceSha !== sourceFingerprint(s.load());
  });

  // 2.5. manual retractions — a pinned manual skip on a session that already
  // has a summary means the user judged it not worth keeping: delete the
  // summary so the next repo update drops its content, ledger row and cost
  // (drop handling keys on the file being gone). Machine skips never retract:
  // verdicts recompute every run and may flip as evidence changes.
  const rowByKey = new Map(result.rows.map((r) => [r.key, r]));
  for (const s of sessions) {
    const row = rowByKey.get(`${s.agent}:${s.sessionId}`);
    if (!row || !row.manual || row.verdict !== "skip") continue;
    const existing = findExistingSummary(repoPath, s.sessionId);
    if (!existing) continue;
    if (opts.dryRun) {
      result.notes.push(
        `dry run: would retract summary ${existing.index}-${existing.name}.md (pinned manual skip)`,
      );
      continue;
    }
    try {
      unlinkSync(existing.path);
      result.retracted.push({ index: existing.index, name: existing.name });
    } catch (err) {
      result.notes.push(
        `retracting ${existing.path} failed: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  // an empty ledger for a repo with no sessions is not a change; a new
  // install-marker header line is (even with unchanged rows)
  // render with the (possibly new) marker ts so a fresh header doesn't read
  // as a row change on the next run
  const decisionsChanged =
    (result.rows.length > 0 && renderDecisionRows(result.rows, marker.ts) !== decisionsBefore) ||
    marker.created;

  if (opts.dryRun) {
    log(
      `${sessions.length} sessions: ${triage.stats.keep} keep, ${triage.stats.skip} skip; ` +
        `${result.stale.length} keep session(s) need a summary` +
        (decisionsChanged ? "; decisions.tsv would change" : ""),
    );
    for (const r of result.rows) log(`  ${r.verdict.padEnd(4)} ${r.key.slice(0, 24)}…  ${r.reason}`);
    return result;
  }

  // 3. decisions ledger — refreshed every run; manual rows preserved
  if (decisionsChanged) {
    mkdirSync(join(repoPath, ".memory", "triage"), { recursive: true });
    writeFileSync(decisionsFile, renderDecisionRows(result.rows, marker.ts));
  }
  const RIDES_ALONG = "triage decisions updated — committed with the next memory update";
  const orphans = dirtyUnder(repoPath, ".memory/sessions", ".memory/repo.md");
  const pendingDrop = hasPendingDrop(repoPath);
  if (result.stale.length === 0 && orphans.length === 0 && !pendingDrop) {
    if (decisionsChanged) result.notes.push(RIDES_ALONG);
    return result;
  }
  if ((result.stale.length > 0 || pendingDrop) && !opts.llm) {
    if (result.stale.length > 0)
      result.notes.push(
        `${result.stale.length} session(s) need summaries but no API key is stored — run \`memory-for-agents --set-key\` and the next commit (or \`memory-for-agents --hook\`) catches up`,
      );
    if (result.retracted.length > 0 || pendingDrop)
      result.notes.push(
        "retracted summary drop is pending; the repo memory update needs an API key",
      );
    return result;
  }

  // retracted summaries ride into the commit as deletions; git add stages
  // them. Untracked deletions (file never committed) stage as nothing — skip
  // those so the pathspec doesn't fail the whole commit.
  for (const r of result.retracted) {
    const path = rel(join(sessionsDir(repoPath), `${r.index}-${r.name}.md`));
    if (!result.committed.includes(path) && isDirty(repoPath, path)) result.committed.push(path);
  }

  // 4. summarize stale keep sessions (existing index/name reused)
  for (const session of result.stale) {
    try {
      const r = await summarizeSession(session, repoPath, { llm: opts.llm! });
      result.summarized.push({ index: r.index, name: r.name });
      result.committed.push(rel(r.file));
    } catch (err) {
      result.failed.push({
        session: session.sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 5. repo memory + agent entry points (non-fatal, as in every other mode)
  const candidates: string[] = [...result.committed];
  if (result.summarized.length > 0 || result.retracted.length > 0 || pendingDrop) {
    try {
      const repo = await updateRepoMemory({ cwd: repoPath, llm: opts.llm! });
      if (repo) candidates.push(rel(repoMemoryPath(repoPath)));
    } catch (err) {
      result.notes.push(`repo memory update failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  try {
    const sync = syncAgents(repoPath, opts.agents ?? []);
    if (sync) candidates.push(...syncedFiles(sync));
  } catch (err) {
    result.notes.push(`agent sync failed: ${err instanceof Error ? err.message : err}`);
  }
  ensureGitignore(repoPath); // managed block; may already exist from the summary writes
  candidates.push(".gitignore");

  // self-healing: tool-owned files left dirty by an earlier interrupted run
  // (e.g. summaries written before it was killed) ride along too — .memory
  // is never hand-edited, so dirty there means the tool wrote it
  for (const path of orphans) {
    if (!candidates.includes(path)) candidates.push(path);
  }

  // mixed-ownership files: stage only when the tool's block is the whole change
  const MIXED = new Map<string, (c: string) => string>([
    ["AGENTS.md", stripBlock],
    [".gitignore", stripGitignoreBlock],
    ...AGENT_SHIMS.map((s) => [s.file, (c: string) => c] as const),
  ]);
  result.committed = [];
  for (const path of candidates) {
    if (!MIXED.has(path)) {
      result.committed.push(path);
      continue;
    }
    if (!isDirty(repoPath, path)) continue; // nothing of this file to commit
    if (blockOnlyChange(repoPath, path, MIXED.get(path)!)) result.committed.push(path);
    else result.withheld.push(path);
  }

  // 6. commit what the tool wrote — never a commit for decisions alone
  if (result.committed.length === 0) {
    if (decisionsChanged) result.notes.push(RIDES_ALONG);
    return result;
  }
  if (decisionsChanged) result.committed.push(rel(decisionsFile));
  try {
    const sha = commitMemory(repoPath, result.committed, `Memory: ${describe(result)}`);
    result.commitSha = sha;
    log(`memory commit ${sha}: ${result.committed.length} file(s)`);
  } catch (err) {
    result.notes.push(`memory commit failed: ${err instanceof Error ? err.message : err}`);
  }
  return result;
}

function describe(r: HookResult): string {
  const parts: string[] = [];
  const n = r.summarized.length;
  if (n > 0)
    parts.push(
      `session${n > 1 ? "s" : ""} ${r.summarized.map((s) => s.index).join(", ")} summar${n > 1 ? "ies" : "y"}`,
    );
  const m = r.retracted.length;
  if (m > 0)
    parts.push(
      `session${m > 1 ? "s" : ""} ${r.retracted.map((s) => s.index).join(", ")} retracted`,
    );
  if (parts.length === 0) return "repo memory and agent sync";
  return `${parts.join(", ")}, repo update, agent sync`;
}
