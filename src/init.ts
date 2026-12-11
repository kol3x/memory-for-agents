import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveApiKey, storeKey, keyFilePath, readHidden } from "./keys.js";
import { installHook, installedTarget, HOOK_DIR, HOOK_FILE } from "./hook.js";
import { discoverSessions } from "./discovery.js";
import { readInstallMarker } from "./triage.js";
import { runTriage } from "./triage.js";

/**
 * `--init`: seamless first-time setup in a target repo.
 *
 *   npx memory-for-agents init [repo-path]
 *
 * Steps (all LLM-free — nothing is summarized until the next real commit):
 *   1. node version check (node:sqlite needs 22.13+/23.4+)
 *   2. OpenRouter key: reuse stored/env, else hidden prompt → 0600 keyfile
 *   3. self-install: copy package.json + dist/ into ~/.memory-for-agents/tool
 *      (npx caches are ephemeral — the hook needs a stable path)
 *   4. install the post-commit hook pointing at the installed dist
 *   5. record the repo in the registry (for --uninstall)
 *   6. dry-run triage preview — what the next commit would pick up
 *
 * Re-running `init` is the upgrade path: the tool dir is refreshed, hook
 * paths are stable, so no per-repo re-setup. `--uninstall` reverses it.
 */

/** node:sqlite is unflagged from 22.13 (LTS backport) and 23.4; any 24+ is fine. */
export const NODE_MIN = "22.13";

export function nodeMeetsMinimum(version = process.versions.node): boolean {
  const [major, minor] = version.split(".").map(Number);
  if (major >= 24) return true;
  if (major === 22) return minor >= 13;
  if (major === 23) return minor >= 4;
  return false;
}

/** User-level home for everything the tool owns outside repos. */
export function toolHomeDir(): string {
  return join(homedir(), ".memory-for-agents");
}

/** Where the installed copy of the tool lives (hook points here). */
export function toolInstallDir(): string {
  return join(toolHomeDir(), "tool");
}

/** Registry of repos init has hooked (one `<path>\t<date>` per line). */
export function registryPath(): string {
  return join(toolHomeDir(), "repos.tsv");
}

/** Absolute package root of the running tool (works from src/ and dist/). */
export function packageRoot(): string {
  return fileURLToPath(new URL("..", import.meta.url));
}

export function nodeVersionError(version = process.versions.node): Error {
  return new Error(
    `node ${NODE_MIN}+ required (found ${version}) — node:sqlite needs it. ` +
      `Install a current LTS via nvm/fnm and retry.`,
  );
}

export function copyTool(
  from = packageRoot(),
  dest = toolInstallDir(),
): { dest: string; copied: "created" | "updated" } {
  if (!existsSync(join(from, "dist", "cli.js")))
    throw new Error(`no compiled dist at ${join(from, "dist")} — run \`npm run build\` first`);
  const existed = existsSync(join(dest, "package.json"));
  rmSync(join(dest, "dist"), { recursive: true, force: true });
  cpSync(join(from, "dist"), join(dest, "dist"), { recursive: true });
  cpSync(join(from, "package.json"), join(dest, "package.json"));
  return { dest, copied: existed ? "updated" : "created" };
}

export function recordRepo(repoPath: string, file = registryPath(), now = new Date()): void {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  const existing = readRegistry(file);
  if (existing.includes(repoPath)) return;
  appendFileSync(file, `${repoPath}\t${now.toISOString()}\n`);
}

export function readRegistry(file = registryPath()): string[] {
  try {
    return readFileSync(file, "utf-8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => l.split("\t")[0]);
  } catch {
    return [];
  }
}

const HOOK_HEADER = "# memory-for-agents post-commit hook";

export interface UninstallResult {
  /** repos whose core.hooksPath was removed */
  unhooked: string[];
  /** repos where the generated hook script was deleted */
  scriptsRemoved: string[];
  /** registry entries dropped (dirs gone) */
  pruned: string[];
}

/** Remove the hook from the given repos (default: the whole registry). */
export function uninstallRepos(
  repoPaths = readRegistry(),
  file = registryPath(),
): UninstallResult {
  const result: UninstallResult = { unhooked: [], scriptsRemoved: [], pruned: [] };
  for (const repo of repoPaths) {
    if (!existsSync(join(repo, ".git"))) {
      result.pruned.push(repo);
      continue;
    }
    const git = (args: string[], allowFail = false): string => {
      try {
        return execFileSync("git", ["-C", repo, ...args], { encoding: "utf-8" }).trim();
      } catch (err) {
        if (allowFail) return "";
        throw err;
      }
    };
    if (git(["config", "--get", "core.hooksPath"], true) === HOOK_DIR) {
      git(["config", "--unset", "core.hooksPath"]);
      result.unhooked.push(repo);
    }
    const script = join(repo, HOOK_DIR, HOOK_FILE);
    try {
      if (readFileSync(script, "utf-8").includes(HOOK_HEADER)) {
        rmSync(script);
        result.scriptsRemoved.push(repo);
        // drop the hook dir too when it has nothing else in it
        try {
          rmSync(join(repo, HOOK_DIR));
        } catch {
          // not empty or already gone
        }
      }
    } catch {
      // no script — nothing to remove
    }
  }
  // rewrite the registry: drop unhooked and pruned entries; delete when empty
  const kept = readRegistry(file).filter(
    (p) => !result.unhooked.includes(p) && !result.pruned.includes(p),
  );
  if (kept.length === 0) rmSync(file, { force: true });
  else writeFileSync(file, kept.join("\n") + "\n");
  return result;
}

export interface InitOptions {
  repoPath: string;
  packageRootDir?: string;
  toolDest?: string;
  registryFile?: string;
  apiKeyPath?: string;
  prompt?: (promptText?: string) => Promise<string>;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  log?: (msg: string) => void;
}

/** Run every init step; throws on the fatal ones (node version, no key). */
export async function runInit(opts: InitOptions): Promise<void> {
  const log = opts.log ?? ((msg: string) => console.log(msg));
  const env = opts.env ?? process.env;

  // 1. node version
  if (!nodeMeetsMinimum(opts.nodeVersion)) throw nodeVersionError(opts.nodeVersion);
  log(`node ${process.versions.node}: ok`);

  // 2. key — env or stored keyfile wins; prompt only when neither exists
  const keyPath = opts.apiKeyPath ?? keyFilePath();
  if (!resolveApiKey(env, keyPath)) {
    const key = await (opts.prompt ?? readHidden)("paste your OpenRouter key (hidden), Enter to store: ");
    if (!key) throw new Error("no key given — get one at openrouter.ai and retry, or set OPENROUTER_API_KEY");
    storeKey(key, keyPath);
    log(`key stored at ${keyPath} (0600, outside every repo)`);
  } else {
    log("key: found");
  }

  // 3. self-install (stable path — npx caches are ephemeral)
  const copy = copyTool(opts.packageRootDir, opts.toolDest);
  log(`tool ${copy.copied} at ${copy.dest}`);

  // 4. hook into the target repo
  const inst = installHook(opts.repoPath, installedTarget(copy.dest));
  log(`.githooks/post-commit ${inst.hook}; core.hooksPath ${inst.hooksPath}`);
  if (inst.installMarker === "created")
    log("install marker written — sessions from before today stay off the repo memory (--all includes them)");

  // 5. registry for --uninstall
  recordRepo(opts.repoPath, opts.registryFile);

  // 6. triage preview — read-only, nothing written
  try {
    const sessions = discoverSessions(opts.repoPath);
    const cutoff = readInstallMarker(opts.repoPath) ?? Date.now();
    const result = runTriage(sessions, opts.repoPath, { installCutoffMs: cutoff });
    log(
      `triage preview: ${result.stats.total} session(s) — keep ${result.stats.keep}, skip ${result.stats.skip} (dry run, nothing written)`,
    );
  } catch (err) {
    log(`triage preview skipped: ${err instanceof Error ? err.message : err}`);
  }

  log(
    "done — the next commit in this repo triggers memory automatically. useful commands:\n" +
      "  npx memory-for-agents --triage <repo>          review what will be summarized\n" +
      "  npx memory-for-agents --backfill <repo> [--all]  summarize history now\n" +
      "  npx memory-for-agents --uninstall [repo]        remove the hook",
  );
}
