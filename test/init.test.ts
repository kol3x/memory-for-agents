import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import {
  nodeMeetsMinimum,
  nodeVersionError,
  recordRepo,
  readRegistry,
  uninstallRepos,
  runInit,
} from "../src/install/init.js";
import { installHook } from "../src/install/hook.js";
import { storeKey } from "../src/install/keys.js";

const sh = (args: string[], cwd: string) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();

/** like sh, but tolerates a missing key (exit 1) — returns "" then */
const shMaybe = (args: string[], cwd: string): string => {
  try {
    return sh(args, cwd);
  } catch {
    return "";
  }
};

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "mfa-init-"));
  sh(["init", "-q"], dir);
  sh(["config", "user.name", "Test"], dir);
  sh(["config", "user.email", "test@example.com"], dir);
  sh(["config", "commit.gpgsign", "false"], dir);
  writeFileSync(join(dir, "README.md"), "repo\n");
  sh(["add", "README.md"], dir);
  sh(["commit", "-q", "-m", "init"], dir);
  return dir;
}

describe("nodeMeetsMinimum", () => {
  // node:sqlite unflagged from 22.13 (LTS backport) and 23.4
  const cases: Array<[string, boolean]> = [
    ["21.7.3", false],
    ["22.5.0", false],
    ["22.12.9", false],
    ["22.13.0", true],
    ["22.20.0", true],
    ["23.3.0", false],
    ["23.4.0", true],
    ["24.16.0", true],
  ];
  for (const [version, expected] of cases)
    it(`node ${version} → ${expected}`, () => expect(nodeMeetsMinimum(version)).toBe(expected));

  it("builds a helpful error for old node", () => {
    expect(nodeVersionError("22.5.0").message).toContain("22.13");
  });
});

describe("registry", () => {
  it("records repos once and reads them back", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    recordRepo("/a/repo", file);
    recordRepo("/a/repo", file);
    recordRepo("/b/repo", file);
    expect(readRegistry(file)).toEqual(["/a/repo", "/b/repo"]);
  });
});

describe("uninstallRepos", () => {
  it("unsets hooksPath, removes the generated script, prunes the registry", () => {
    const repoA = makeRepo();
    const repoB = makeRepo();
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    installHook(repoA);
    recordRepo(repoA, file);
    recordRepo(repoB, file); // never installed — dir gone case is covered by prune
    rmSync(repoB, { recursive: true, force: true });

    const result = uninstallRepos([repoA, repoB], file);
    expect(result.unhooked).toEqual([repoA]);
    expect(result.scriptsRemoved).toEqual([repoA]);
    expect(result.pruned).toEqual([repoB]);
    expect(shMaybe(["config", "--get", "core.hooksPath"], repoA)).toBe("");
    expect(existsSync(join(repoA, ".githooks", "post-commit"))).toBe(false);
    expect(readRegistry(file)).toEqual([]);
    // empty registry file is deleted
    expect(existsSync(file)).toBe(false);
  });

  it("leaves a foreign hooksPath and foreign hook dir alone", () => {
    const repo = makeRepo();
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    writeFileSync(join(repo, "own-hook"), "#!/bin/sh\n# mine\n");
    sh(["config", "core.hooksPath", "elsewhere"], repo);
    recordRepo(repo, file);

    const result = uninstallRepos([repo], file);
    expect(result.unhooked).toEqual([]);
    expect(result.scriptsRemoved).toEqual([]);
    expect(sh(["config", "--get", "core.hooksPath"], repo)).toBe("elsewhere");
    expect(readRegistry(file)).toEqual([repo]);
  });
});

describe("runInit", () => {
  it("runs every step LLM-free: key check, hook, registry, preview", async () => {
    const repo = makeRepo();
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    const keyPath = join(mkdtempSync(join(tmpdir(), "mfa-key-")), "openrouter.key");
    storeKey("sk-test", keyPath);
    const logs: string[] = [];

    await runInit({
      repoPath: repo,
      registryFile,
      apiKeyPath: keyPath,
      nodeVersion: process.versions.node,
      log: (m) => logs.push(m),
    });

    // hook points at this running install's compiled dist
    const script = readFileSync(join(repo, ".githooks", "post-commit"), "utf-8");
    expect(script).toContain(join("dist", "cli.js"));
    expect(script).not.toContain("tsx");
    expect(sh(["config", "--get", "core.hooksPath"], repo)).toBe(".githooks");
    // install marker written into decisions.tsv (cutoff starts now)
    expect(readFileSync(join(repo, ".memory", "triage", "decisions.tsv"), "utf-8")).toContain("# installed: ");
    // registry + logs
    expect(readRegistry(registryFile)).toEqual([repo]);
    expect(logs.join("\n")).toContain("key: found");
    expect(logs.join("\n")).toContain("triage preview:");
    expect(logs.join("\n")).toContain("done");
  });

  it("stores a prompted key owner-only when none is set", async () => {
    const repo = makeRepo();
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    const keyPath = join(mkdtempSync(join(tmpdir(), "mfa-key-")), "openrouter.key");

    await runInit({
      repoPath: repo,
      registryFile,
      apiKeyPath: keyPath,
      nodeVersion: process.versions.node,
      prompt: async () => "sk-prompted",
      log: () => {},
    });

    expect(readFileSync(keyPath, "utf-8").trim()).toBe("sk-prompted");
    const { statSync } = await import("node:fs");
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  it("fails hard on an old node before touching anything", async () => {
    const repo = makeRepo();
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    await expect(
      runInit({
        repoPath: repo,
        registryFile,
        apiKeyPath: join(mkdtempSync(join(tmpdir(), "mfa-key-")), "openrouter.key"),
        nodeVersion: "22.5.0",
        log: () => {},
      }),
    ).rejects.toThrow(/22\.13/);
    expect(readRegistry(registryFile)).toEqual([]);
    expect(existsSync(join(repo, ".githooks"))).toBe(false);
  });
});
